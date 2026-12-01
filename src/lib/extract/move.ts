import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { alreadyReversed, reverses, UNDID, type Reversal, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/export/paths";
import { clipAtWord } from "@/lib/text/clip";
import type { EditResult } from "./edit";
import { renamedLine, renamedRows } from "./place";
import { TOP_OF_LIST } from "./top-of-list";
import { HEADING_LEVELS, headingPaths, headingWords, isHeading, levelOf, REMOVED_STATUS } from "./outline";

/**
 * D-313. Rows picked on Requirements moved under a heading anywhere in the list, earlier or later
 * (Nikki, Oakland CC: the RFP's Section 10 sets the response's sections, and 5.C's questions answer
 * under its 2.0). The rows go to the end of that heading's section in the order they read, and keep
 * their words, number, page link, gates, owner and work: only their place changes, so Draft and the
 * Word response put them where the heading is.
 *
 * Order is `ordinal`, then the order rows were written (`inDocumentOrder`). A move gives each moved
 * row the next ordinal after the row it follows and renumbers the rows after it only as far as it must
 * to keep their order, so most rows keep their "#N". A heading moved with them is set one level under
 * the heading, keeping the levels among the moved headings, so it nests there and doesn't close it.
 * One `requirement.moved` event holds every ordinal and level it changed; Undo puts them back.
 *
 * D-349: the top of the list is a place to move to as well (Joana, State of Minnesota: the cover page
 * lines she added had to read before #1). The rows take the first ordinals and the other rows move
 * down only as far as they must, so no ordinal goes below 0 and "#N" reads the same on every page.
 * Headings among them keep their levels.
 *
 * D-582 (Joana, Maryland: 2.3 fell out of the response after its rows were moved apart one by one): a picked
 * heading brings its section, and a section can go after another heading's section, at that heading's level, so
 * "put 2.3 right after 2.2" is one move. "Move only the heading" (`with_rows: false`) keeps the D-313 move.
 */

/** How many rows one move takes; the page picks at most a screenful's worth more than this. */
export const MOVE_MOST = 300;

export { TOP_OF_LIST };

type Requirement = typeof requirements.$inferSelect;
type Row = Requirement & { rowid: number };
/** [requirement id, before, after]. */
export type Change = [string, number, number];
/** [requirement id, before, after]; a heading added by hand may have no level stored. */
export type LevelChange = [string, number | null, number | null];

/** A heading as the menu and the toast name it: its number and words, clipped. */
export const headingName = (h: Pick<Requirement, "requirement_text" | "source_label">) => clipAtWord(headingWords(h), 60);
/** A row as the toast names it: a heading by its words, any other row by its label or "#N". */
const named = (r: Pick<Requirement, "source_label" | "ordinal" | "kind" | "requirement_text">) => (isHeading(r) ? headingName(r) : (r.source_label ?? `#${r.ordinal + 1}`));

/** Every row of the RFP, removed ones too, in the order the list reads, with the order they were written. */
function allRows(db: Db, rfp_id: string): Row[] {
  return db
    .select({ ...getTableColumns(requirements), rowid: sql<number>`rowid` })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal), sql`rowid`)
    .all();
}

/** The order of every row, in a few characters: a move's Undo runs only while the list reads as the move left it. */
function orderPrint(db: Db, rfp_id: string): string {
  const order = allRows(db, rfp_id).map((r) => `${r.requirement_id}:${r.ordinal}`).join(",");
  return createHash("sha256").update(order).digest("hex").slice(0, 16);
}

/** D-582: under a heading (the end of its section, one level deeper) or after its section (at its level). */
export const MOVE_PLACES = ["under", "after"] as const;
export type MovePlace = (typeof MOVE_PLACES)[number];

export interface MoveInput {
  rfp_id: string;
  requirement_ids: readonly string[];
  /** The heading the rows go under or after, or TOP_OF_LIST. */
  under: string;
  place?: MovePlace;
  /** D-582: a picked heading brings the rows of its section; false moves the heading alone, as D-313 did. */
  with_rows?: boolean;
}

/** A picked heading and the rows of its section that move with it. */
export interface Brought {
  heading: Requirement;
  rows: Requirement[];
}

export interface MovePlan {
  /** Null for the top of the list. */
  under: Requirement | null;
  place: MovePlace;
  /** The rows the person picked, in the order they read. */
  picked: Requirement[];
  /** Every row that moves: the picked rows and the sections they bring, in the order they read. */
  moved: Requirement[];
  /** D-582: what each picked heading brings; empty for a heading with no rows or a move of the heading alone. */
  brings: Brought[];
  /** After a section: the row the moved rows now read before, if any. */
  next: Requirement | null;
  ordinals: Change[];
  levels: LevelChange[];
}

/**
 * D-582. The picked rows with the section of each picked heading: every row its heading path holds, and the
 * removed rows among them in their places, so a removed row put back later returns under the same heading.
 * One step, so the preview, the move and Ask read the same rows.
 */
export function withSections(all: readonly Row[], live: readonly Row[], ids: readonly string[]): { ids: Set<string>; brings: Brought[] } {
  const picked = new Set(ids);
  const out = new Set(ids);
  const brings: Brought[] = [];
  const paths = headingPaths([...live]);
  const inSection = (r: Row, h: Row) => r.status !== REMOVED_STATUS && !!paths.get(r.requirement_id)?.some((p) => p.requirement_id === h.requirement_id);
  for (const h of live) {
    if (!picked.has(h.requirement_id) || !isHeading(h)) continue;
    // A heading inside another picked heading's section is already coming with it.
    if (paths.get(h.requirement_id)?.some((p) => p.requirement_id !== h.requirement_id && picked.has(p.requirement_id))) continue;
    const at = all.indexOf(h as Row);
    const rows: Row[] = [];
    for (let i = at + 1; i < all.length; i++) {
      const r = all[i];
      if (r.status === REMOVED_STATUS) {
        rows.push(r);
        continue;
      }
      if (!inSection(r, h)) break;
      rows.push(r);
    }
    // Removed rows after the section's last row stay where they are: they read before the next section as much as after this one.
    while (rows.length && rows[rows.length - 1].status === REMOVED_STATUS) rows.pop();
    for (const r of rows) out.add(r.requirement_id);
    brings.push({ heading: h, rows: rows.filter((r) => r.status !== REMOVED_STATUS) });
  }
  return { ids: out, brings };
}

/** What a move would change, or why it can't be made, in a sentence. */
export function planMove(db: Db, input: MoveInput): string | MovePlan {
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (!ids.length) return "Choose the rows to move first.";
  if (ids.length > MOVE_MOST) return `Move up to ${MOVE_MOST} rows at a time.`;
  const place: MovePlace = input.place ?? "under";
  const all = allRows(db, input.rfp_id);
  const live = all.filter((r) => r.status !== REMOVED_STATUS);
  const chosen = live.filter((r) => ids.includes(r.requirement_id));
  if (chosen.length !== ids.length) return "One of those rows is gone. Reload the page and try again.";
  const { ids: pickedIds, brings } = input.with_rows === false ? { ids: new Set(ids), brings: [] } : withSections(all, live, ids);
  const liveMoved = live.filter((r) => pickedIds.has(r.requirement_id));
  if (liveMoved.length > MOVE_MOST) return `${chosen.length === 1 ? headingName(chosen[0]) : "Those headings"} ${chosen.length === 1 ? "brings" : "bring"} ${liveMoved.length - chosen.length} rows with ${chosen.length === 1 ? "its section" : "their sections"}. Move up to ${MOVE_MOST} rows at a time: move part of it.`;
  if (input.under === TOP_OF_LIST) return planTop(all, live, [...pickedIds], chosen, brings);
  const under = live.find((r) => r.requirement_id === input.under);
  if (!under) return "That heading is gone. Reload the page and try again.";
  if (!isHeading(under)) return `Rows move ${place === "after" ? "after a section" : "under a heading"}. Choose a heading.`;
  if (ids.includes(under.requirement_id)) return place === "after" ? "A section cannot go after itself. Clear its tick, or choose another heading." : "A heading cannot move under itself. Clear its tick, or choose another heading.";
  const picked = pickedIds;
  const moved = liveMoved;
  if (picked.has(under.requirement_id)) {
    const holder = brings.find((b) => b.rows.some((r) => r.requirement_id === under.requirement_id))!.heading;
    return `${headingName(under)} is in the section of ${headingName(holder)}, which moves with it. Choose a heading outside it, or choose "Move only the heading".`;
  }
  const inside = headingPaths(live).get(under.requirement_id)?.find((h) => picked.has(h.requirement_id));
  if (inside) return `${headingName(under)} sits under ${headingName(inside)}, which you picked. A heading cannot move under its own rows. Choose a heading outside it.`;
  if (place === "after" && !isHeading(moved[0])) return `Only a section goes after a section, and ${named(moved[0])} is not a heading. To move these rows, choose "Under the heading".`;

  // Each section a picked heading brings moves as one block: its heading takes the place's level (under: one level
  // under the heading; after: the heading's level) and its rows keep their depth below it, so picked sections set at
  // different levels land side by side. Headings moved without a section keep their levels among themselves.
  const movedHeadings = moved.filter(isHeading);
  const deepest = HEADING_LEVELS[HEADING_LEVELS.length - 1];
  if (place === "under" && movedHeadings.length && levelOf(under) >= deepest) return `${headingName(under)} is a level ${deepest} heading, the deepest there is. Under it a heading would be level ${deepest + 1}.`;
  const lands = place === "after" ? levelOf(under) : levelOf(under) + 1;
  const levelAfter = new Map<string, number>();
  for (const b of brings) {
    const shift = lands - levelOf(b.heading);
    for (const h of [b.heading, ...b.rows.filter(isHeading)]) levelAfter.set(h.requirement_id, levelOf(h) + shift);
  }
  const loose = movedHeadings.filter((h) => !levelAfter.has(h.requirement_id));
  if (loose.length) {
    const top = Math.min(...loose.map(levelOf));
    const shift = place === "after" ? lands - top : Math.max(lands - top, 0);
    for (const h of loose) levelAfter.set(h.requirement_id, levelOf(h) + shift);
  }
  // Headings nested in a section keep their nesting, so they can't sink past the deepest level.
  const sunk = movedHeadings.find((h) => levelAfter.get(h.requirement_id)! > deepest);
  if (sunk) return `${headingName(sunk)} would be level ${levelAfter.get(sunk.requirement_id)}, and Signet has ${deepest} heading levels.`;
  const levels: LevelChange[] = movedHeadings.flatMap((h) => (levelAfter.get(h.requirement_id) === levelOf(h) ? [] : [[h.requirement_id, h.heading_level, levelAfter.get(h.requirement_id)!] as LevelChange]));

  // The heading's section without the moved rows: the rows go after its last row, under it or after it by their levels.
  const rest = live.filter((r) => !picked.has(r.requirement_id));
  const paths = headingPaths(rest);
  let anchor = under;
  for (const r of rest) if (r === under || paths.get(r.requirement_id)?.some((h) => h.requirement_id === under.requirement_id)) anchor = r;

  // The whole list, removed rows in their places, with the moved rows after the anchor.
  const order = all.filter((r) => !picked.has(r.requirement_id));
  order.splice(order.indexOf(anchor) + 1, 0, ...all.filter((r) => picked.has(r.requirement_id)));

  // Each moved row takes the next ordinal; any other row keeps its own while it still reads after the one before.
  const ordinals: Change[] = [];
  let prev: { ordinal: number; rowid: number } | null = null;
  for (const r of order) {
    const keeps: boolean = !picked.has(r.requirement_id) && (!prev || r.ordinal > prev.ordinal || (r.ordinal === prev.ordinal && r.rowid > prev.rowid));
    const ordinal: number = keeps || !prev ? r.ordinal : prev.ordinal + 1;
    if (ordinal !== r.ordinal) ordinals.push([r.requirement_id, r.ordinal, ordinal]);
    prev = { ordinal, rowid: r.rowid };
  }

  // Check the outline the move makes: under, every moved row sits under the heading; after, none does.
  const ordinalAfter = new Map(ordinals.map(([id, , to]) => [id, to] as const));
  const after = order
    .filter((r) => r.status !== REMOVED_STATUS)
    .map((r) => ({ ...r, ordinal: ordinalAfter.get(r.requirement_id) ?? r.ordinal, heading_level: levelAfter.get(r.requirement_id) ?? r.heading_level }));
  const placed = headingPaths(after);
  const holds = (r: Requirement) => !!placed.get(r.requirement_id)?.some((h) => h.requirement_id === under.requirement_id);
  const outside = moved.find((r) => (place === "under" ? !holds(r) : holds(r)));
  if (outside) return `${named(outside)} would not sit ${place === "under" ? "under" : "after"} ${headingName(under)} there, so nothing moved. Choose the rows again without it.`;
  const last = moved[moved.length - 1];
  const next = after[after.findIndex((r) => r.requirement_id === last.requirement_id) + 1] ?? null;
  if (!ordinals.length && !levels.length) return `${blockName({ picked: chosen, moved, brings })} ${chosen.length === 1 && moved.length === 1 ? "is" : "are"} already ${place === "after" ? `right after ${headingName(under)}` : `at the end of ${headingName(under)}`}.`;
  return { under, place, picked: chosen, moved, brings, next: next && live.find((r) => r.requirement_id === next.requirement_id)!, ordinals, levels };
}

/** The rows a move takes, as its preview and toast name them: "2.3 and its 41 rows", "C" or "4 rows". */
export function blockName(plan: Pick<MovePlan, "picked" | "moved" | "brings">): string {
  if (plan.picked.length === 1) {
    const n = plan.moved.length - 1;
    return n > 0 ? `${named(plan.picked[0])} and its ${n === 1 ? "1 row" : `${n} rows`}` : named(plan.picked[0]);
  }
  return `${plan.moved.length} rows`;
}

/** D-349: the picked rows at the top of the list, in the order they read, before every other row. */
function planTop(all: Row[], live: Row[], ids: string[], chosen: Requirement[], brings: Brought[]): string | MovePlan {
  const picked = new Set(ids);
  const moved = live.filter((r) => picked.has(r.requirement_id));
  const rest = all.filter((r) => !picked.has(r.requirement_id));
  const already = live.slice(0, moved.length).every((r) => picked.has(r.requirement_id));
  if (already || !rest.length) return `${blockName({ picked: chosen, moved, brings })} ${chosen.length === 1 && moved.length === 1 ? "is" : "are"} already at the top of the list.`;
  // The moved rows first, from the lowest ordinal there is (0 on a list nobody moved before); each other row keeps its own while it still reads after the one before.
  const start = Math.min(...all.map((r) => r.ordinal));
  const ordinals: Change[] = [];
  let prev: { ordinal: number; rowid: number } | null = null;
  for (const r of [...all.filter((r) => picked.has(r.requirement_id)), ...rest]) {
    // A row that would share the place before it moves down too, so no row picks up a letter ("#9a").
    const keeps: boolean = !picked.has(r.requirement_id) && !!prev && r.ordinal > prev.ordinal;
    const ordinal: number = keeps ? r.ordinal : prev ? prev.ordinal + 1 : start;
    if (ordinal !== r.ordinal) ordinals.push([r.requirement_id, r.ordinal, ordinal]);
    prev = { ordinal, rowid: r.rowid };
  }
  return { under: null, place: "under", picked: chosen, moved, brings, next: null, ordinals, levels: [] };
}

/** Where a move puts the rows, as the toast and the preview say it. */
export const placeName = (plan: Pick<MovePlan, "under">) => (plan.under ? headingName(plan.under) : "the top of the list");

/** D-582: where the rows land, in words: "under 2.3 …", "after 2.2 … and its rows, before 2.4 …", "to the top of the list". */
export function landing(plan: Pick<MovePlan, "under" | "place" | "next">): string {
  if (!plan.under) return "to the top of the list";
  if (plan.place === "under") return `under ${headingName(plan.under)}`;
  const before = plan.next ? `, before ${isHeading(plan.next) ? headingName(plan.next) : named(plan.next)}` : "";
  return `after ${headingName(plan.under)} and its rows${before}`;
}

const rowsWord = (n: number) => (n === 1 ? "1 row" : `${n} rows`);
const firstNames = (rows: readonly Requirement[], n = 3) => (rows.length <= n ? rows.map(named).join(", ") : `${rows.slice(0, n).map(named).join(", ")} and ${rows.length - n} more`);

/**
 * D-582. What a move will do, before the press: the rows, where they land, what each picked heading brings (by
 * name, so a section that sweeps up more than the person meant shows before anything moves) and the new levels.
 */
export function moveWords(plan: MovePlan, input: Pick<MoveInput, "with_rows"> = {}): string {
  const out = [`Move ${blockName(plan)} ${landing(plan)}.`];
  const shown = plan.brings.slice(0, 4);
  for (const b of shown) out.push(b.rows.length ? `${headingName(b.heading)} brings ${rowsWord(b.rows.length)}: ${firstNames(b.rows)}.` : `${headingName(b.heading)} has no rows. Only the heading moves.`);
  if (plan.brings.length > shown.length) out.push(`${plan.brings.length - shown.length} more sections come with their rows.`);
  if (input.with_rows === false && plan.picked.some(isHeading)) out.push("Only the heading moves. The rows under it stay where they are.");
  const top = plan.moved.find(isHeading);
  const level = (id: string) => plan.levels.find((c) => c[0] === id)?.[2];
  if (plan.under && plan.place === "after" && top) out.push(`${headingName(top)} ${level(top.requirement_id) ? "becomes" : "stays"} a level ${level(top.requirement_id) ?? levelOf(top)} heading, like ${headingName(plan.under)}.`);
  // Every other heading whose level changes, by name when it is one, so a heading set at the wrong level shows.
  const changed = plan.levels.filter((c) => !(plan.place === "after" && c[0] === top?.requirement_id));
  if (plan.under && changed.length) {
    const one = changed.length === 1 ? plan.moved.find((r) => r.requirement_id === changed[0][0]) : undefined;
    const who = one ? `${headingName(one)} becomes` : `${changed.length} headings among them become`;
    const where = plan.place === "under" ? `, so ${one ? "it sits" : "they sit"} under ${headingName(plan.under)}` : "";
    out.push(`${who} level ${[...new Set(changed.map((c) => c[2]))].join(" and ")}${where}.`);
  }
  out.push(`${plan.moved.length === 1 ? "It keeps its" : "They keep their"} words, page links and gates.`);
  return out.join(" ");
}

/** Sets each row's ordinal and level to one side of the changes: `to` for the move, `from` for its undo. */
function apply(db: Db, ordinals: readonly Change[], levels: readonly LevelChange[], side: 1 | 2) {
  for (const c of ordinals) db.update(requirements).set({ ordinal: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
  for (const c of levels) db.update(requirements).set({ heading_level: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
}

/** The toast, Undo this turn and Activity: "Moved 2.3 … and its 41 rows, after 2.2 … and its rows, before 2.4 …", or "C moved under 5.0 …". */
export const moveSentence = (plan: MovePlan) => (plan.picked.length === 1 && plan.moved.length > 1 ? `Moved ${blockName(plan)}, ${landing(plan)}.` : `${blockName(plan)} moved ${landing(plan)}.`);

/** D-313. The picked rows moved under the heading, in one event the page's Undo and Ask's Undo this turn take back. */
export function moveRequirements(db: Db, input: MoveInput & { actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Moving rows needs a named person." };
  const plan = planMove(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    apply(txDb(tx), plan.ordinals, plan.levels, 2);
    const order = orderPrint(txDb(tx), input.rfp_id);
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.moved",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: plan.under?.requirement_id ?? plan.moved[0].requirement_id,
      // `moved` names every row that moved, sections included, so Read again keeps them where they are (D-383).
      metadata: { under: plan.under?.requirement_id ?? TOP_OF_LIST, place: plan.place, picked: plan.picked.map((r) => r.requirement_id), moved: plan.moved.map((r) => r.requirement_id), ordinals: plan.ordinals, levels: plan.levels, order, says: moveSentence(plan) },
    });
  });
  // D-429: other rows with no number of their own read a new "#N" name, so the toast says how many.
  return { ok: true, message: `${moveSentence(plan)}${renamedLine(renamedRows(db, plan.ordinals, plan.moved.map((r) => r.requirement_id)))}`, batch: correlation_id };
}

const changes = <C extends Change | LevelChange>(v: unknown, ok: (x: unknown) => boolean): C[] | null => (Array.isArray(v) && v.every((c) => Array.isArray(c) && c.length === 3 && typeof c[0] === "string" && ok(c[1]) && ok(c[2])) ? (v as C[]) : null);
const isNumber = (x: unknown) => typeof x === "number";

/**
 * A move goes back while the list reads as the move left it (no row added, moved or renumbered since)
 * and every heading it touched holds the level it left. Its reverse is a move too, sides swapped.
 */
export const reverseMoved: Reverser = (db, e, by): Reversal => {
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  const ordinals = changes<Change>(m.ordinals, isNumber);
  const levels = changes<LevelChange>(m.levels, (x) => x === null || isNumber(x));
  if (!ordinals || !levels || typeof m.order !== "string") return { ok: false, why: "The record does not say where the rows were before, so they stay where they are now." };
  const now = new Map(db.select().from(requirements).where(eq(requirements.rfp_id, e.rfp_id ?? "")).all().map((r) => [r.requirement_id, r] as const));
  const moved = orderPrint(db, e.rfp_id ?? "") !== m.order || ordinals.some(([id, , to]) => now.get(id)?.ordinal !== to) || levels.some(([id, , to]) => now.get(id)?.heading_level !== to);
  if (moved) return { ok: false, why: "The list has changed around those rows since, so they stay where they are now." };
  apply(db, ordinals, levels, 1);
  const order = orderPrint(db, e.rfp_id ?? "");
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "requirement.moved",
    reason: by.reason ?? UNDID,
    related_object_type: "requirement",
    related_object_id: e.related_object_id,
    metadata: {
      under: m.under,
      moved: m.moved,
      ordinals: ordinals.map(([id, from, to]) => [id, to, from]),
      levels: levels.map(([id, from, to]) => [id, to, from]),
      order,
      undo: true,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

/** The reason a move taken back on the page carries, which Activity shows beside it. */
export const UNMOVED = "Undo on Requirements put these rows back where they were.";

/** D-313. A move taken back from its toast, by the reverser Undo this turn uses. */
export function unmoveRequirements(db: Db, principal: Principal, input: { rfp_id: string; batch: string }): { ok: boolean; message: string } {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.correlation_id, input.batch), eq(workflow_events.event_type, "requirement.moved")))
    .orderBy(desc(workflow_events.sequence))
    .get() as WorkflowEventRow | undefined;
  if (!e) return { ok: false, message: "There is no move to undo." };
  if (alreadyReversed(db, input.rfp_id, e.event_id)) return { ok: false, message: "That move is already undone." };
  const done = db.transaction((tx) => reverseMoved(txDb(tx), e, { principal, undoes_turn: input.batch, reason: UNMOVED }));
  const m = (e.metadata ?? {}) as { ordinals?: Change[]; moved?: string[] };
  const back = done.ok ? renamedLine(renamedRows(db, m.ordinals ?? [], m.moved ?? []), true) : "";
  return done.ok ? { ok: true, message: `The rows are back where they were.${back}` } : { ok: false, message: done.why };
}
