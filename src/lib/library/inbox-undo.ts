import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, type Reversal, type Reverser } from "@/lib/actions/reverse";
import { notSignetsOwn } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { content_items, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { contentDeletePreview, erase } from "./delete";
import type { FromRfps } from "./edit";

/**
 * D-566. The way back for a From RFPs decision, in a batch or alone: a rejected answer comes back to From RFPs, an
 * added entry leaves the Library, and an updated entry gets its words back (`reverseSave`). Each decision writes its
 * batch id on its event (`from_rfps`), and each comes back through the one reverser registry, so the page's Undo, Ask's
 * Undo this turn and an agent's undo_call take it back the same way. A decision whose reversing event names it no
 * longer counts as decided (`undoneDecisionIds`), so its answer is offered again.
 */

type Meta = { why?: unknown; from_rfps?: unknown; shipped_before?: FromRfps["shipped_before"] | null; title?: unknown; candidate?: unknown };
const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Meta;
const stays = (why: string): Reversal => ({ ok: false, why });

/** Whether an event is a From RFPs decision, which its batch's Undo takes back. */
export const fromRfps = (e: WorkflowEventRow) => typeof meta(e).from_rfps === "string";

/** The kinds of event a decision's way back writes. */
const REVERSING = ["content.candidate_reopened", "content.deleted", "content.edited", "content.candidate_replaced"] as const;

/**
 * The decision events an Undo took back: one read of the reversing events, so a decided answer whose decision was
 * undone is offered again. Every reader of "decided" goes through it (the Inbox, edit proposals, the carry's line).
 */
export function undoneDecisionIds(db: Pick<Db, "select">): Set<string> {
  const rows = db
    .select({ r: sql<string>`json_extract(${workflow_events.metadata}, '$.reverses')` })
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, [...REVERSING]), sql`json_extract(${workflow_events.metadata}, '$.reverses') is not null`))
    .all();
  return new Set(rows.map((x) => x.r));
}

/**
 * Per candidate, the event that hid it as the reader's (`content.candidate_replaced`: a read again, or the Undo of an
 * add), while no Undo or later read took that back. A hidden piece of a final is as if the final never had it.
 */
export function readerHidden(db: Pick<Db, "select">, candidates: readonly string[]): Map<string, string> {
  if (!candidates.length) return new Map();
  const undone = undoneDecisionIds(db);
  const rows = db
    .select({ id: workflow_events.event_id, c: sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')` })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.candidate_replaced"), inArray(sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')`, [...candidates])))
    .all();
  return new Map(rows.filter((r) => !undone.has(r.id)).map((r) => [r.c, r.id]));
}

/** Whether a reversing event already names this decision, so a second way back (the page's, then Ask's) does nothing twice. */
const reversedAlready = (db: Db, e: WorkflowEventRow) =>
  !!db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, [...REVERSING]), sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${e.event_id}`))
    .get();

/** A sent proposal's piece points back where it pointed before the decision made it this entry's words (D-152). */
export function restoreShipped(db: Db, e: WorkflowEventRow) {
  const was = meta(e).shipped_before;
  const id = typeof meta(e).candidate === "string" && (meta(e).candidate as string).startsWith("shipped_answer:") ? (meta(e).candidate as string).slice("shipped_answer:".length) : null;
  if (!was || !id) return;
  db.update(shipped_answers).set({ content_item_id: was.content_item_id, match: was.match as typeof shipped_answers.$inferSelect.match, match_score: was.match_score }).where(eq(shipped_answers.shipped_answer_id, id)).run();
}

/** A rejected answer comes back to From RFPs. Nothing else changed when it was rejected, so nothing else moves. */
const reopen: Reverser = (db, e, by) => {
  if (reversedAlready(db, e)) return stays("That answer is back in From RFPs already.");
  appendEvent(db, by.principal, {
    event_type: "content.candidate_reopened",
    reason: by.reason ?? "Undo put this answer back in From RFPs.",
    related_object_type: e.related_object_type,
    related_object_id: e.related_object_id,
    metadata: { ...reverses(e, by), rfp_id: (e.metadata as { rfp_id?: unknown } | null)?.rfp_id ?? null },
  });
  return { ok: true };
};
reopen.takes = fromRfps;

/**
 * An entry added from From RFPs leaves the Library, while nothing has built on it: no answer cites it, it has no
 * newer version, no trust decision, no other entry folded into it and nobody worked on it since. It goes through the
 * same erase as a delete, and its `content.deleted` event carries no origin, so a later import or add of the same
 * answer is never erased by it.
 */
const unadd: Reverser = (db, e, by) => {
  const item = e.related_object_id ? db.select().from(content_items).where(eq(content_items.content_item_id, e.related_object_id)).get() : undefined;
  const title = `“${item?.title ?? (typeof meta(e).title === "string" ? meta(e).title : "That entry")}”`;
  if (!item) return stays(`${title} is no longer in the library, so there is nothing to take out.`);
  const preview = contentDeletePreview(db, item.content_item_id);
  if (preview?.cited_by) return stays(`${title} stays: an answer cited it.`);
  if (preview?.folded.length) return stays(`${title} stays: another entry was folded into it.`);
  if (item.version !== 1) return stays(`${title} stays: it has a newer version.`);
  const batch = typeof meta(e).from_rfps === "string" ? (meta(e).from_rfps as string) : "";
  const later = db
    .select({ id: workflow_events.event_id, batch: workflow_events.correlation_id, type: workflow_events.event_type })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), eq(workflow_events.related_object_id, item.content_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const lastTrust = later.find((x) => x.type === "content.trust_status_changed");
  const approvedWithTheAdd = !!lastTrust && lastTrust.batch === batch;
  if (item.trust_status !== e.new_state && !approvedWithTheAdd) return stays(`${title} stays: it has had a trust decision.`);
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), notSignetsOwn(), eq(workflow_events.related_object_id, item.content_item_id), ne(workflow_events.correlation_id, batch)))
    .get();
  if (since) return stays(`${title} stays: someone worked on it since.`);
  erase(db, [item.content_item_id]);
  restoreShipped(db, e);
  appendEvent(db, by.principal, {
    event_type: "content.deleted",
    previous_state: item.trust_status,
    reason: by.reason ?? `Undo took "${item.title}" back out of the library.`,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    // No origin: a content.deleted with one is erased again at every import (`reapplyLibraryDeletes`).
    metadata: { title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
};
unadd.takes = fromRfps;

/** Zoom-out step 5: why an answer of a final added from its RFP was offered, so its Undo says so. */
export const FINAL_ADDED = "final_added";

/**
 * D-626. An answer a read again (or a final's add, `FINAL_ADDED`) offered leaves From RFPs while nobody has decided it, so the read reads as never
 * made. It is hidden as the reader's, never as a person's rejection (`read_again_undone`).
 */
const withdrawOffer: Reverser = (db, e, by) => {
  if (reversedAlready(db, e)) return stays("That answer is out of From RFPs already.");
  const candidate = typeof meta(e).candidate === "string" ? (meta(e).candidate as string) : null;
  if (!candidate) return { ok: true };
  if (personDecided(db, candidate)) return stays("someone decided it");
  // A later read already hid it: it is out of From RFPs, which is what this Undo wants.
  if (decidedBy(db, candidate, ["content.candidate_replaced"])) return { ok: true };
  appendEvent(db, by.principal, {
    event_type: "content.candidate_replaced",
    reason: by.reason ?? (meta(e).why === FINAL_ADDED ? "Undo took back adding the final." : "Undo took back reading the proposal again."),
    related_object_type: e.related_object_type,
    related_object_id: e.related_object_id,
    metadata: { ...reverses(e, by), candidate, why: "read_again_undone", ...(meta(e).why === FINAL_ADDED && { final: true }), rfp_id: (e.metadata as { rfp_id?: unknown } | null)?.rfp_id ?? null },
  });
  return { ok: true };
};
withdrawOffer.takes = fromRfps;

/** Whether one of these events decided this candidate and no Undo took it back. */
function decidedBy(db: Db, candidate: string, types: readonly WorkflowEventType[]): boolean {
  const undone = undoneDecisionIds(db);
  return db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, [...types]), sql`json_extract(${workflow_events.metadata}, '$.candidate') = ${candidate}`))
    .all()
    .some((r) => !undone.has(r.id));
}

/** Whether a person decided this candidate (added, used for an update or rejected it), never a reader's hiding (D-626). */
export const personDecided = (db: Db, candidate: string) => decidedBy(db, candidate, ["content.created", "content.edited", "content.candidate_dismissed"]);

export const INBOX_REVERSERS = {
  "content.candidate_dismissed": reopen,
  // D-626: a read again's replaced answer comes back; the answer it offered leaves while undecided.
  "content.candidate_replaced": reopen,
  "content.candidate_offered": withdrawOffer,
  "content.created": unadd,
} satisfies Record<string, Reverser>;
