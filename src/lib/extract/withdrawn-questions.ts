import { and, desc, eq, inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { sme_questions, workflow_events } from "@/lib/domain/schema";

/**
 * D-524 PR 2. The expert questions Remove from the list withdraws with a row the buyer's new version dropped, and the
 * ways they come back. Its own module, so the row's Put back (requirement-undo.ts) and the reversers registry read it
 * without reading the act itself.
 */

/** The reason every event of the act carries in its metadata, and which the reverser below takes. */
export const NOT_IN_NEW_VERSION = "not_in_new_version";
/** The reason Activity shows beside each row and question the act took off. */
export const TAKEN_OFF = "The buyer's new version does not ask this question.";

/** An expert question still out: not answered and not withdrawn. */
export const OPEN_QUESTION = ["draft", "pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"] as const;

/** Whether the event was written by Remove from the list. */
export const ours = (e: Pick<WorkflowEventRow, "metadata">) => (e.metadata as { reason?: unknown } | null)?.reason === NOT_IN_NEW_VERSION;

/** Withdraws the row's open expert questions under the act. Nobody is told: the question leaves the expert's list. */
export function withdrawOpenQuestions(db: Db, principal: Principal, rfp_id: string, requirement_id: string): number {
  const open = db.select().from(sme_questions).where(and(eq(sme_questions.requirement_id, requirement_id), inArray(sme_questions.status, [...OPEN_QUESTION]))).all();
  for (const q of open) {
    db.update(sme_questions).set({ status: "withdrawn" }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
    appendEvent(db, principal, {
      rfp_id,
      event_type: "sme_question.withdrawn",
      previous_state: q.status,
      new_state: "withdrawn",
      reason: TAKEN_OFF,
      related_object_type: "sme_question",
      related_object_id: q.sme_question_id,
      metadata: { reason: NOT_IN_NEW_VERSION, requirement_id, domain: q.domain },
    });
  }
  return open.length;
}

/** The newest event on a record, so a reverse runs only while nothing happened to it since. */
function newestOn(db: Db, id: string) {
  return db.select({ id: workflow_events.event_id }).from(workflow_events).where(eq(workflow_events.related_object_id, id)).orderBy(desc(workflow_events.sequence)).get();
}

/** An expert question the act withdrew goes back to where it was, while nothing has happened to it since. */
const reverseWithdrawnQuestion: Reverser = (db, e, by) => {
  const q = e.related_object_id ? db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, e.related_object_id)).get() : undefined;
  if (!q) return { ok: false, why: "The expert question is gone.", alone: true };
  if (q.status !== "withdrawn" || newestOn(db, q.sme_question_id)?.id !== e.event_id) return { ok: false, why: "Someone changed the expert question since, so it stays as it is.", alone: true };
  const back = (e.previous_state ?? "pending_dispatch_approval") as (typeof OPEN_QUESTION)[number];
  db.update(sme_questions).set({ status: back }).where(eq(sme_questions.sme_question_id, q.sme_question_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "sme_question.put_back",
    previous_state: "withdrawn",
    new_state: back,
    reason: by.reason ?? null,
    related_object_type: "sme_question",
    related_object_id: q.sme_question_id,
    metadata: { ...reverses(e, by), requirement_id: q.requirement_id, domain: q.domain },
  });
  return { ok: true };
};
reverseWithdrawnQuestion.takes = ours;

/** The act's own reverser, in the one registry. Its `requirement.removed` goes back by the row's own reverser. */
export const NOT_IN_NEW_VERSION_REVERSERS = { "sme_question.withdrawn": reverseWithdrawnQuestion } as const;

/**
 * Put back on one row the act took off brings back that row's expert questions too, each while nothing has happened to
 * it since. Called after the row itself is back.
 */
export function putBackQuestions(db: Db, by: Pick<Reversing, "principal" | "reason">, removal: WorkflowEventRow): void {
  if (!ours(removal) || !removal.related_object_id || !removal.rfp_id) return;
  const withdrawn = (
    db
      .select()
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, removal.rfp_id), eq(workflow_events.correlation_id, removal.correlation_id), eq(workflow_events.event_type, "sme_question.withdrawn")))
      .all() as WorkflowEventRow[]
  ).filter((e) => ours(e) && (e.metadata as { requirement_id?: unknown } | null)?.requirement_id === removal.related_object_id);
  const reversing: Reversing = { principal: by.principal, reason: by.reason, undoes_turn: removal.correlation_id };
  for (const e of withdrawn) reverseWithdrawnQuestion(db, e, reversing);
}
