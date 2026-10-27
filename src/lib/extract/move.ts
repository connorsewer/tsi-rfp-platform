import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reversal, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirements, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { recordEvent } from "@/lib/export/paths";
import { clipAtWord } from "@/lib/text/clip";
import type { EditResult } from "./edit";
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
 */

/** How many rows one move takes; the page picks at most a screenful's worth more than this. */
export const MOVE_MOST = 300;

type Requirement = typeof requirements.$inferSelect;
type Row = Requirement & { rowid: number };
/** [requirement id, before, after]. */
export type Change = [string, number, number];

export interface MovePlan {
  under: Requirement;
  moved: Requirement[];
  ordinals: Change[];
  levels: Change[];
}

const named = (r: Pick<Requirement, "source_label" | "ordinal">) => r.source_label ?? `#${r.ordinal + 1}`;
/** A heading as the menu and the toast name it: its number and words, clipped. */
export const headingName = (h: Pick<Requirement, "requirement_text" | "source_label">) => clipAtWord(headingWords(h), 60);

/** Every row of the RFP, removed ones too, in the order the list reads, with the order they were written. */
function allRows(db: Db, rfp_id: string): Row[] {
  return db
    .select({ ...getTableColumns(requirements), rowid: sql<number>`rowid` })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal), sql`rowid`)
    .all();
}

/** What a move would change, or why it can't be made, in a sentence. */
export function planMove(db: Db, input: { rfp_id: string; requirement_ids: readonly string[]; under: string }): string | MovePlan {
  const ids = [...new Set(input.requirement_ids.filter(Boolean))];
  if (!ids.length) return "Pick the rows to move first.";
  if (ids.length > MOVE_MOST) return `Move up to ${MOVE_MOST} rows at a time.`;
  const all = allRows(db, input.rfp_id);
  const live = all.filter((r) => r.status !== REMOVED_STATUS);
  const under = live.find((r) => r.requirement_id === input.under);
  if (!under) return "That heading is gone. Reload and try again.";
  if (!isHeading(under)) return "Rows move under a heading. Pick a heading.";
  if (ids.includes(under.requirement_id)) return "A heading can't move under itself. Unpick it, or pick another heading.";
  const picked = new Set(ids);
  const moved = live.filter((r) => picked.has(r.requirement_id));
  if (moved.length !== ids.length) return "One of those rows is gone. Reload and try again.";

  // A heading moved with the rows goes one level under the heading, the moved headings keeping their levels among themselves.
  const movedHeadings = moved.filter(isHeading);
  const top = Math.min(...movedHeadings.map(levelOf));
  const shift = movedHeadings.length ? Math.max(levelOf(under) + 1 - top, 0) : 0;
  const deepest = HEADING_LEVELS[HEADING_LEVELS.length - 1];
  if (movedHeadings.length && levelOf(under) >= deepest) return `${headingName(under)} is a level ${deepest} heading, the deepest there is, so a heading can't go under it. Unpick the headings, or pick a heading higher up.`;
  const levelAfter = new Map(movedHeadings.map((h) => [h.requirement_id, Math.min(levelOf(h) + shift, deepest)] as const));
  const levels: Change[] = movedHeadings.flatMap((h) => (levelAfter.get(h.requirement_id) === levelOf(h) ? [] : [[h.requirement_id, levelOf(h), levelAfter.get(h.requirement_id)!] as Change]));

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
  if (outside) return `${named(outside)} wouldn't sit under ${headingName(under)} there, so nothing moved. Pick the rows again without it.`;
  if (!ordinals.length && !levels.length) return `${moved.length === 1 ? `${named(moved[0])} is` : "They are"} already at the end of ${headingName(under)}.`;
  return { under, moved, ordinals, levels };
}

/** Sets each row's ordinal and level to one side of the changes: `to` for the move, `from` for its undo. */
function apply(db: Db, ordinals: readonly Change[], levels: readonly Change[], side: 1 | 2) {
  for (const c of ordinals) db.update(requirements).set({ ordinal: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
  for (const c of levels) db.update(requirements).set({ heading_level: c[side] }).where(eq(requirements.requirement_id, c[0])).run();
}

const sentence = (plan: MovePlan) => `${plan.moved.length === 1 ? named(plan.moved[0]) : `${plan.moved.length} rows`} moved under ${headingName(plan.under)}.`;

/** D-313. The picked rows moved under the heading, in one event the page's Undo and Ask's Undo this turn take back. */
export function moveRequirements(db: Db, input: { rfp_id: string; requirement_ids: readonly string[]; under: string; actor_id: string }): EditResult {
  if (!input.actor_id) return { ok: false, message: "Moving rows needs a named person." };
  const plan = planMove(db, input);
  if (typeof plan === "string") return { ok: false, message: plan };
  const correlation_id = randomUUID();
  db.transaction((tx) => {
    apply(txDb(tx), plan.ordinals, plan.levels, 2);
    recordEvent(tx, {
      rfp_id: input.rfp_id,
      event_type: "requirement.moved",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id,
      related_object_type: "requirement",
      related_object_id: plan.under.requirement_id,
      metadata: { under: plan.under.requirement_id, moved: plan.moved.map((r) => r.requirement_id), ordinals: plan.ordinals, levels: plan.levels },
    });
  });
  return { ok: true, message: sentence(plan), batch: correlation_id };
}

const changes = (v: unknown): Change[] | null => (Array.isArray(v) && v.every((c) => Array.isArray(c) && c.length === 3 && typeof c[0] === "string" && typeof c[1] === "number" && typeof c[2] === "number") ? (v as Change[]) : null);

/**
 * A move goes back while every row it touched still holds the ordinal and level it left: the rows
 * read where they did before. Its reverse is a move too, with each change's sides swapped.
 */
export const reverseMoved: Reverser = (db, e, by): Reversal => {
  const m = (e.metadata ?? {}) as Record<string, unknown>;
  const ordinals = changes(m.ordinals);
  const levels = changes(m.levels);
  if (!ordinals || !levels) return { ok: false, why: "The record doesn't say where the rows were before, so they stay where they are now." };
  const now = new Map(db.select().from(requirements).where(eq(requirements.rfp_id, e.rfp_id ?? "")).all().map((r) => [r.requirement_id, r] as const));
  const moved = ordinals.some(([id, , to]) => now.get(id)?.ordinal !== to) || levels.some(([id, , to]) => now.get(id)?.heading_level !== to);
  if (moved) return { ok: false, why: "The list has changed around those rows since, so they stay where they are now." };
  apply(db, ordinals, levels, 1);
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
  if (!e) return { ok: false, message: "There's no move to undo." };
  const undone = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${e.event_id}`))
    .get();
  if (undone) return { ok: false, message: "That move is already undone." };
  const done = db.transaction((tx) => reverseMoved(txDb(tx), e, { principal, undoes_turn: input.batch, reason: UNMOVED }));
  return done.ok ? { ok: true, message: "The rows are back where they were." } : { ok: false, message: done.why };
}
