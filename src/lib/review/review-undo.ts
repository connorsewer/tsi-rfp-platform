import { and, asc, eq, gt, inArray, ne } from "drizzle-orm";
import { notSignetsOwn } from "@/lib/domain/actor-kind";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import { review_requests, sme_questions, workflow_events } from "@/lib/domain/schema";

/**
 * The reverse of moving an expert question's due date, for Undo
 * this turn (`@/lib/actions/reverse`): the earlier date comes back on the question and on the open
 * links that took the new one, and so does the status when the move took the question off overdue.
 * It runs only while the question still holds the date the move left and nobody has worked on it
 * since; otherwise the date stays, and Undo says why. The reverse is a due date change too, with
 * the sides swapped.
 */
type Moved = { previous_due_at?: unknown; due_at?: unknown; review_ids?: unknown; domain?: unknown };

const reverseDueChange: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as Moved;
  const q = e.related_object_id ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
  if (!q) return { ok: false, why: "The question is gone, so there is no date to put back." };
  if (typeof m.due_at !== "string" || q.due_at !== m.due_at) return { ok: false, why: "Its due date changed since, so it stays." };
  if (q.status !== e.new_state) return { ok: false, why: "The question moved on since, so its date stays." };
  // Anything a person or an agent did on the question after the move; marking it overdue is the system's, and the status check above covers it.
  // A later move Undo already took back, and its reverse, count as nothing.
  const since = withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(gt(workflow_events.sequence, e.sequence), notSignetsOwn(), eq(workflow_events.related_object_id, q.sme_question_id)))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  );
  if (since.length) return { ok: false, why: "Someone worked on the question since, so its date stays." };

  const previous = typeof m.previous_due_at === "string" ? m.previous_due_at : null;
  const status = (e.previous_state ?? q.status) as typeof q.status;
  db.update(sme_questions).set({ due_at: previous, status }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  const ids = Array.isArray(m.review_ids) ? m.review_ids.filter((id): id is string => typeof id === "string") : [];
  if (ids.length)
    db.update(review_requests)
      .set({ due_at: previous })
      .where(and(inArray(review_requests.review_id, ids), eq(review_requests.status, "open"), eq(review_requests.due_at, m.due_at)))
      .run();
  appendEvent(db, by.principal, {
    rfp_id: q.rfp_id,
    event_type: "sme_question.due_changed",
    previous_state: q.status,
    new_state: status,
    reason: UNDID,
    related_object_type: "sme_question",
    related_object_id: q.sme_question_id,
    metadata: { domain: q.domain, previous_due_at: m.due_at, due_at: previous, review_ids: ids, ...reverses(e, by) },
  });
  return { ok: true };
};

/** Undo this turn: a question's earlier words come back, while it holds the words the change left and isn't answered. */
const reverseWords: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: { subject?: unknown; body?: unknown }; after?: { subject?: unknown; body?: unknown }; domain?: unknown };
  const q = e.related_object_id ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
  if (!q) return { ok: false, why: "The question is gone, so there are no words to put back." };
  if (q.status === "answered" || q.status === "withdrawn") return { ok: false, why: `The question is ${q.status} now, so its words stay.` };
  if (typeof m.before?.subject !== "string" || typeof m.before?.body !== "string") return { ok: false, why: "The record does not say what the question said before, so it stays." };
  if (q.subject !== m.after?.subject || q.body !== m.after?.body) return { ok: false, why: "Its words changed since, so they stay." };
  db.update(sme_questions).set({ subject: m.before.subject, body: m.before.body }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: q.rfp_id,
    event_type: "sme_question.words_changed",
    previous_state: q.status,
    new_state: q.status,
    reason: UNDID,
    related_object_type: "sme_question",
    related_object_id: q.sme_question_id,
    metadata: { domain: q.domain, before: { subject: q.subject, body: q.body }, after: { subject: m.before.subject, body: m.before.body }, ...reverses(e, by) },
  });
  return { ok: true };
};

/** The Review event Undo this turn can reverse. An earlier version's words brought back are `withdrawRestored`'s (`lib/draft/draft-undo.ts`). */
export const REVIEW_REVERSERS = {
  "sme_question.due_changed": reverseDueChange,
  "sme_question.words_changed": reverseWords,
} satisfies Record<string, Reverser>;
