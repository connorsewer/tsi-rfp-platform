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

export interface MovePlan {
  /** Null for the top of the list. */
  under: Requirement | null;
  moved: Requirement[];
  ordinals: Change[];
  levels: LevelChange[];
}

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

/** What a move would change, or why it can't be made, in a sentence. */
export function planMove(db: Db, input: { rfp_id: string; requirement_ids: readonly string[]; under: string }): string | MovePlan {
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (!ids.length) return "Choose the rows to move first.";
  if (ids.length > MOVE_MOST) return `Move up to ${MOVE_MOST} rows at a time.`;
  const all = allRows(db, input.rfp_id);
  const live = all.filter((r) => r.status !== REMOVED_STATUS);
  if (input.under === TOP_OF_LIST) return planTop(all, live, ids);
  const under = live.find((r) => r.requirement_id === input.under);
  if (!under) return "That heading is gone. Reload the page and try again.";
  if (!isHeading(under)) return "Rows move under a heading. Choose a heading.";
  if (ids.includes(under.requirement_id)) return "A heading cannot move under itself. Clear its tick, or choose another heading.";
  const picked = new Set(ids);
  const moved = live.filter((r) => picked.has(r.requirement_id));
  if (moved.length !== ids.length) return "One of those rows is gone. Reload the page and try again.";
  const inside = headingPaths(live).get(under.requirement_id)?.find((h) => picked.has(h.requirement_id));
  if (inside) return `${headingName(under)} sits under ${headingName(inside)}, which you picked. A heading cannot move under its own rows. Choose a heading outside it.`;

  // A heading moved with the rows goes one level under the heading, the moved headings keeping their levels among themselves.
  const movedHeadings = moved.filter(isHeading);
  const top = Math.min(...movedHeadings.map(levelOf));
  const shift = movedHeadings.length ? Math.max(levelOf(under) + 1 - top, 0) : 0;
  const deepest = HEADING_LEVELS[HEADING_LEVELS.length - 1];
  if (movedHeadings.length && levelOf(under) >= deepest) return `${headingName(under)} is a level ${deepest} heading, the deepest there is, so a heading cannot go under it. Clear the ticks on the headings, or choose a heading at level 1, 2 or 3.`;
  // Headings nested among the moved rows keep their nesting, so they can't sink past the deepest level.
  if (Math.max(...movedHeadings.map(levelOf)) + shift > deepest) return `The headings you picked nest too deep to go under ${headingName(under)}: Signet has ${deepest} heading levels. Choose a heading at a higher level, or move fewer levels of headings.`;
  const levelAfter = new Map(movedHeadings.map((h) => [h.requirement_id, levelOf(h) + shift] as const));
  const levels: LevelChange[] = movedHeadings.flatMap((h) => (levelAfter.get(h.requirement_id) === levelOf(h) ? [] : [[h.requirement_id, h.heading_level, levelAfter.get(h.requirement_id)!] as LevelChange]));

  // The heading's section without the moved rows: the rows go after its last row.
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

  // Check the outline the move makes: every moved row sits under the heading.
  const ordinalAfter = new Map(ordinals.map(([id, , to]) => [id, to] as const));
  const after = order
    .filter((r) => r.status !== REMOVED_STATUS)
    .map((r) => ({ ...r, ordinal: ordinalAfter.get(r.requirement_id) ?? r.ordinal, heading_level: levelAfter.get(r.requirement_id) ?? r.heading_level }));
  const placed = headingPaths(after);
  const outside = moved.find((r) => !placed.get(r.requirement_id)?.some((h) => h.requirement_id === under.requirement_id));
  if (outside) return `${named(outside)} would not sit under ${headingName(under)} there, so nothing moved. Choose the rows again without it.`;
  if (!ordinals.length && !levels.length) return `${moved.length === 1 ? `${named(moved[0])} is` : "They are"} already at the end of ${headingName(under)}.`;
  return { under, moved, ordinals, levels };
}

/** D-349: the picked rows at the top of the list, in the order they read, before every other row. */
function planTop(all: Row[], live: Row[], ids: string[]): string | MovePlan {
  const picked = new Set(ids);
  const moved = live.filter((r) => picked.has(r.requirement_id));
  if (moved.length !== ids.length) return "One of those rows is gone. Reload the page and try again.";
  const rest = all.filter((r) => !picked.has(r.requirement_id));
  const already = live.slice(0, moved.length).every((r) => picked.has(r.requirement_id));
  if (already || !rest.length) return `${moved.length === 1 ? `${named(moved[0])} is` : "They are"} already at the top of the list.`;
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
  return { under: null, moved, ordinals, levels: [] };
}

/** Where a move puts the rows, as the toast and the preview say it. */
export const placeName = (plan: Pick<MovePlan, "under">) => (plan.under ? headingName(plan.under) : "the top of the list");

/** Sets each row's ordinal and level to one side of the changes: `to` for the move, `from` for its undo. */
function apply(db: Db, ordinals: readonly Change[], levels: readonly LevelChange[], side: 1 | 2) {
  for (const c of ordinals) db.update(requirements).set({ ordinal: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
  for (const c of levels) db.update(requirements).set({ heading_level: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
}

const sentence = (plan: MovePlan) => `${plan.moved.length === 1 ? named(plan.moved[0]) : `${plan.moved.length} rows`} moved ${plan.under ? "under" : "to"} ${placeName(plan)}.`;

/** D-313. The picked rows moved under the heading, in one event the page's Undo and Ask's Undo this turn take back. */
export function moveRequirements(db: Db, input: { rfp_id: string; requirement_ids: readonly string[]; under: string; actor_id: string }): EditResult {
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
      metadata: { under: plan.under?.requirement_id ?? TOP_OF_LIST, moved: plan.moved.map((r) => r.requirement_id), ordinals: plan.ordinals, levels: plan.levels, order },
    });
  });
  // D-429: other rows with no number of their own read a new "#N" name, so the toast says how many.
  return { ok: true, message: `${sentence(plan)}${renamedLine(renamedRows(db, plan.ordinals, plan.moved.map((r) => r.requirement_id)))}`, batch: correlation_id };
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
