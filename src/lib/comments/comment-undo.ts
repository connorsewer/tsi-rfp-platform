import { and, eq, gt, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { answer_comments } from "@/lib/domain/schema";
import { labelOf, wasResolved } from "./comments";

/**
 * D-211: Undo this turn for the comment acts Ask runs as the person. Each reverse puts the row back
 * exactly as the act found it and appends one event naming the event it reverses, so Activity reads the
 * pair as never made. A comment Ask wrote this turn comes off only while nobody has answered or changed
 * it; once someone has, it stays, as their words now stand on it, and Undo says why.
 */

type Row = typeof answer_comments.$inferSelect;
type Resolved = ReturnType<typeof wasResolved>;

const rowOf = (db: Db, comment_id: string | null): Row | undefined =>
  comment_id ? db.select().from(answer_comments).where(eq(answer_comments.comment_id, comment_id)).get() : undefined;

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as { thread_id?: string; was_resolved?: Resolved };

/** A comment written after this one in its thread, by anyone, that is still there. */
const answered = (db: Db, row: Row) =>
  !!db
    .select({ id: answer_comments.comment_id })
    .from(answer_comments)
    .where(and(eq(answer_comments.thread_id, row.thread_id), gt(answer_comments.ordinal, row.ordinal), isNull(answer_comments.withdrawn_at)))
    .get();

const GONE = { ok: false, why: "That comment is not here any more." } as const;
const ANSWERED = { ok: false, why: "Someone has replied to that comment since, so it stays." } as const;
const CHANGED = { ok: false, why: "Someone has changed that comment since, so it stays." } as const;

/** The event that says what Undo did: the act's own kind of event, named for what it reverses. */
function note(db: Db, e: WorkflowEventRow, by: Parameters<Reverser>[2], row: Row, event_type: WorkflowEventRow["event_type"], states: { previous_state?: string | null; new_state?: string | null } = {}) {
  appendEvent(db, by.principal, {
    rfp_id: row.rfp_id,
    event_type,
    ...states,
    reason: UNDID,
    related_object_type: "answer_comment",
    related_object_id: row.comment_id,
    metadata: { requirement_id: row.requirement_id, label: labelOf(db, row.rfp_id, row.requirement_id), thread_id: row.thread_id, ...reverses(e, by) },
  });
}

/**
 * A comment or reply Ask wrote comes off, while it is still the last word in its thread, unedited and
 * not resolved since. A reply that opened a resolved thread puts the thread back as it was resolved.
 */
const takeBack: Reverser = (db, e, by) => {
  const row = rowOf(db, e.related_object_id);
  if (!row || row.withdrawn_at) return GONE;
  if (answered(db, row)) return ANSWERED;
  if (row.history.length) return CHANGED;
  const root = row.ordinal === 0 ? row : rowOf(db, row.thread_id);
  if (!root) return GONE;
  const reopened = meta(e).was_resolved;
  // A new thread is open as it was written; a reply's thread is as the reply left it.
  if (root.state !== "open") return { ok: false, why: "Someone has resolved that thread since, so the comment stays." };
  db.delete(answer_comments).where(eq(answer_comments.comment_id, row.comment_id)).run();
  if (reopened) db.update(answer_comments).set({ state: "resolved", resolved_by: reopened.by, resolved_at: reopened.at, resolved_note: reopened.note }).where(eq(answer_comments.comment_id, root.comment_id)).run();
  note(db, e, by, row, "comment.withdrawn");
  return { ok: true };
};

/** A comment's words Ask changed go back, while they are still the words it left. */
const unEdit: Reverser = (db, e, by) => {
  const row = rowOf(db, e.related_object_id);
  if (!row || row.withdrawn_at) return GONE;
  const last = row.history.at(-1);
  if (row.body !== e.new_state || !last || last.body !== e.previous_state) return CHANGED;
  db.update(answer_comments).set({ body: last.body, history: row.history.slice(0, -1) }).where(eq(answer_comments.comment_id, row.comment_id)).run();
  note(db, e, by, row, "comment.edited", { previous_state: row.body, new_state: last.body });
  return { ok: true };
};

/** A thread Ask resolved opens again, while it is still resolved by that act. */
const unResolve: Reverser = (db, e, by) => {
  const root = rowOf(db, e.related_object_id);
  if (!root || root.withdrawn_at) return GONE;
  if (root.state !== "resolved" || root.resolved_by !== e.actor_id || root.resolved_note) return { ok: false, why: "That thread has changed since, so it stays as it is." };
  db.update(answer_comments).set({ state: "open", resolved_by: null, resolved_at: null, resolved_note: null }).where(eq(answer_comments.comment_id, root.comment_id)).run();
  note(db, e, by, root, "comment.reopened", { previous_state: "resolved", new_state: "open" });
  return { ok: true };
};

/** A thread Ask opened again is resolved as it was, while nobody has written on it since. */
const unReopen: Reverser = (db, e, by) => {
  const root = rowOf(db, e.related_object_id);
  const was = meta(e).was_resolved;
  if (!root || root.withdrawn_at) return GONE;
  if (!was) return { ok: false, why: "Undo cannot tell who had resolved that thread, so it stays open." };
  if (root.state !== "open") return { ok: false, why: "That thread has changed since, so it stays as it is." };
  const since = db
    .select({ id: answer_comments.comment_id })
    .from(answer_comments)
    .where(and(eq(answer_comments.thread_id, root.thread_id), gt(answer_comments.created_at, e.event_at), isNull(answer_comments.withdrawn_at)))
    .get();
  if (since) return ANSWERED;
  db.update(answer_comments).set({ state: "resolved", resolved_by: was.by, resolved_at: was.at, resolved_note: was.note }).where(eq(answer_comments.comment_id, root.comment_id)).run();
  note(db, e, by, root, "comment.resolved", { previous_state: "open", new_state: "resolved" });
  return { ok: true };
};

/** A comment Ask withdrew comes back where it was, while it is still withdrawn. */
const unWithdraw: Reverser = (db, e, by) => {
  const row = rowOf(db, e.related_object_id);
  if (!row) return GONE;
  if (!row.withdrawn_at) return { ok: false, why: "That comment is back already." };
  db.update(answer_comments).set({ withdrawn_at: null }).where(eq(answer_comments.comment_id, row.comment_id)).run();
  note(db, e, by, row, row.ordinal === 0 ? "comment.added" : "comment.replied");
  return { ok: true };
};

/** Each comment event Undo this turn can reverse, by type: what the six comment acts write. */
export const COMMENT_REVERSERS = {
  "comment.added": takeBack,
  "comment.replied": takeBack,
  "comment.edited": unEdit,
  "comment.resolved": unResolve,
  "comment.reopened": unReopen,
  "comment.withdrawn": unWithdraw,
} satisfies Record<string, Reverser>;
