import { and, asc, eq, gt } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import { buyer_questions, workflow_events } from "@/lib/domain/schema";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { sha256Hex } from "@/lib/text/hash";
import { lastSuggested } from "./buyer-suggestions";
import { READ_EVENT } from "./addendum-answers";

/**
 * WO-ask step 2 (conversion slice A). The reverses of Q&A's acts, for Undo this turn
 * (`@/lib/actions/reverse`). Each runs only while the record still holds what the act left and
 * nobody has worked on it since; otherwise the change stays, and Undo says why.
 *
 * - An added question for the buyer, or a kept suggestion, is removed while it is still an untouched
 *   draft. Nothing references the row, and both events stay on the record; the suggestion it came
 *   from is open again, because `openSuggestions` reads the pair as never made.
 * - Changed words come back exactly as they were, from the edit's own record of them.
 * - A dropped question goes back to where it was: waiting to send, or waiting on the buyer.
 * - A dropped suggestion, or a dropped answer from an addendum, is open again while the list it was
 *   on is still the newest: its reverse is a drop too, and the pair reads as never made.
 */

type Row = typeof buyer_questions.$inferSelect;

const rowOf = (db: Db, e: WorkflowEventRow): Row | undefined =>
  e.related_object_id ? db.select().from(buyer_questions).where(eq(buyer_questions.buyer_question_id, e.related_object_id)).get() : undefined;

/** Whether anyone did anything to the question after this event. A later change Undo already took back, and its reverse, count as nothing. */
const touchedSince = (db: Db, e: WorkflowEventRow, id: string) =>
  withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(gt(workflow_events.sequence, e.sequence), eq(workflow_events.related_object_id, id)))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  ).length > 0;

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;

/** The row's time as it was before the act, while the row still holds the time the act left; otherwise now. */
const timeBack = (q: Row, m: Record<string, unknown>) => (q.updated_at === m.updated_at && typeof m.updated_at_before === "string" ? m.updated_at_before : new Date().toISOString());

/** An added question, or a kept suggestion, comes off while it is still an untouched draft. */
export const removeAddedQuestion: Reverser = (db, e, by) => {
  const q = rowOf(db, e);
  if (!q) return { ok: false, why: "The question is gone, so there is nothing to take back." };
  if (q.status !== "draft") return { ok: false, why: "It was sent to the buyer since, so it stays." };
  if (touchedSince(db, e, q.buyer_question_id)) return { ok: false, why: "Someone worked on the question since, so it stays." };
  db.delete(buyer_questions).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: q.rfp_id,
    event_type: "buyer_question.withdrawn",
    previous_state: "draft",
    new_state: null,
    reason: UNDID,
    related_object_type: "buyer_question",
    related_object_id: q.buyer_question_id,
    metadata: { requirement_id: q.requirement_id, question: q.question_text.slice(0, 280), removed: true, ...reverses(e, by) },
  });
  return { ok: true };
};
// An addendum's answer recorded on its page writes a question too; that is a person's word, never a turn's to take back.
removeAddedQuestion.takes = (e) => typeof meta(e).addendum_answer !== "string";

/** Changed words come back, byte for byte, while the question still holds the words the edit left. */
export const reverseQuestionEdit: Reverser = (db, e, by) => {
  const m = meta(e);
  const q = rowOf(db, e);
  if (!q) return { ok: false, why: "The question is gone, so there are no words to put back." };
  if (q.status !== "draft") return { ok: false, why: "It was sent to the buyer since, so the words stay as sent." };
  if (sha256Hex(q.question_text) !== m.text_sha256 || touchedSince(db, e, q.buyer_question_id)) return { ok: false, why: "Its words changed since, so they stay." };
  const before = m.before_text as string;
  const at = timeBack(q, m);
  db.update(buyer_questions).set({ question_text: before, updated_at: at }).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: q.rfp_id,
    event_type: "buyer_question.edited",
    previous_state: q.status,
    new_state: q.status,
    reason: UNDID,
    related_object_type: "buyer_question",
    related_object_id: q.buyer_question_id,
    metadata: { requirement_id: q.requirement_id, question: before.slice(0, 280), before: q.question_text.slice(0, 280), before_text: q.question_text, text_sha256: sha256Hex(before), updated_at_before: q.updated_at, updated_at: at, ...reverses(e, by) },
  });
  return { ok: true };
};
reverseQuestionEdit.takes = (e) => typeof meta(e).before_text === "string" && typeof meta(e).text_sha256 === "string";

/** A dropped question goes back to waiting to send, or waiting on the buyer, as it was. */
export const reverseQuestionDrop: Reverser = (db, e, by) => {
  const q = rowOf(db, e);
  if (!q) return { ok: false, why: "The question is gone, so there is nothing to put back." };
  if (q.status !== "withdrawn" || touchedSince(db, e, q.buyer_question_id)) return { ok: false, why: "Someone worked on the question since, so it stays." };
  const status = e.previous_state as Row["status"];
  const at = timeBack(q, meta(e));
  db.update(buyer_questions).set({ status, updated_at: at }).where(eq(buyer_questions.buyer_question_id, q.buyer_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: q.rfp_id,
    event_type: "buyer_question.withdrawn",
    previous_state: "withdrawn",
    new_state: status,
    reason: UNDID,
    related_object_type: "buyer_question",
    related_object_id: q.buyer_question_id,
    metadata: { requirement_id: q.requirement_id, question: q.question_text.slice(0, 280), updated_at_before: q.updated_at, updated_at: at, ...reverses(e, by) },
  });
  return { ok: true };
};
// Only a drop from where a question waits; the reverse of an added question is a drop too, and never a turn's own.
reverseQuestionDrop.takes = (e) => (e.previous_state === "draft" || e.previous_state === "sent") && typeof meta(e).reverses !== "string";

/** A dropped suggestion is open again while the list it was on is still the newest. */
export const reverseSuggestionDrop: Reverser = (db, e, by) => {
  if (!e.rfp_id) return { ok: false, why: "That RFP is gone." };
  const last = lastSuggested(db, e.rfp_id);
  if (!last || last.sequence > e.sequence) return { ok: false, why: "New questions were suggested since, so that one stays dropped." };
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "buyer_question.suggestion_dropped",
    reason: UNDID,
    related_object_type: "rfp_opportunity",
    related_object_id: e.rfp_id,
    metadata: { question: meta(e).question, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A dropped answer from an addendum is open again while that addendum's newest read still gives it. */
export const reverseAddendumAnswerDrop: Reverser = (db, e, by) => {
  if (!e.rfp_id || !e.related_object_id) return { ok: false, why: "That addendum is gone." };
  const read = db
    .select({ sequence: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, READ_EVENT), eq(workflow_events.related_object_id, e.related_object_id), gt(workflow_events.sequence, e.sequence)))
    .get();
  if (read) return { ok: false, why: "The addendum was read again since, so that answer stays dropped." };
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "buyer_question.addendum_answer_dropped",
    reason: UNDID,
    related_object_type: "package_item",
    related_object_id: e.related_object_id,
    metadata: { question: meta(e).question, ...reverses(e, by) },
  });
  return { ok: true };
};

/** The Q&A events Undo this turn can reverse. */
export const BUYER_REVERSERS = {
  "buyer_question.drafted": removeAddedQuestion,
  "buyer_question.edited": reverseQuestionEdit,
  "buyer_question.withdrawn": reverseQuestionDrop,
  "buyer_question.suggestion_dropped": reverseSuggestionDrop,
  "buyer_question.addendum_answer_dropped": reverseAddendumAnswerDrop,
} satisfies Record<string, Reverser>;
