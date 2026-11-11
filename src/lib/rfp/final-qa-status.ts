import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { doneCounts, type DoneCounts } from "@/lib/review/question-done";
import { CLOSED_STATES, span, states } from "./lifecycle";
import { rfpIs } from "./state-words";

/**
 * Where Final QA stands on one RFP: not ready, ready to start, in QA, or signed off. Its own module,
 * so open work (which reads it) and Final QA's acts (which read open work) do not import each other.
 * The acts themselves are in `export/final-qa.ts`.
 */

/** "3 of 12 questions are not done yet.", or why there is nothing to check: Final QA's own reason (D-480). */
export function notDoneWords({ questions, done }: Pick<DoneCounts, "questions" | "done">): string {
  const notDone = questions - done;
  if (questions === 0) return "No questions have been extracted yet, so there is nothing to check.";
  return `${notDone} of ${count(questions, "question")} ${notDone === 1 ? "is" : "are"} not done yet.`;
}

/** Final QA can start from here: drafting and the review states before it. */
const STARTABLE = span("drafting", "domain_review");
/** Final QA starts from this state once every question is done. */
export function qaStartable(state: RfpLifecycleState): boolean {
  return STARTABLE.includes(state);
}
/** A sign-off counts from final QA on. */
// Every closed state but a pass: a passed RFP never reached drafting, so it reads as before it.
const AFTER_START: readonly RfpLifecycleState[] = [...span("final_qa", "awaiting_outcome"), ...states(CLOSED_STATES).filter((s) => s !== "no_pursue_closed")];

export type FinalQaStatus =
  | { state: "not_ready"; questions: number; notDone: number; reason: string }
  | { state: "ready"; questions: number }
  | { state: "in_qa"; started_by: string | null; started_at: string | null }
  | { state: "signed_off"; started_by: string | null; started_at: string | null; signed_off_by: string; signed_off_at: string; note: string | null };

function qaEvents(db: Db, rfp_id: string) {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["final_qa.started", "final_qa.signed_off"])))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const started = events.find((e) => e.event_type === "final_qa.started");
  // Only a sign-off after the latest start counts.
  const signedOff = events.find((e) => e.event_type === "final_qa.signed_off" && (!started || e.sequence > started.sequence));
  return { started, signedOff };
}

/** Before drafting has started: Final QA has nothing to check yet, so its page is the one gated line back to Draft. */
export function beforeDrafting(state: RfpLifecycleState): boolean {
  return !STARTABLE.includes(state) && !AFTER_START.includes(state);
}

export function finalQaStatus(db: Db, rfp_id: string): FinalQaStatus {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const { questions, done } = doneCounts(db, rfp_id);
  const notDone = questions - done;
  if (!rfp) return { state: "not_ready", questions, notDone, reason: "No such RFP." };

  if (AFTER_START.includes(rfp.lifecycle_state)) {
    const { started, signedOff } = qaEvents(db, rfp_id);
    const start = { started_by: started?.actor_id ?? null, started_at: started?.event_at ?? null };
    if (signedOff) return { state: "signed_off", ...start, signed_off_by: signedOff.actor_id, signed_off_at: signedOff.event_at, note: signedOff.reason };
    if (rfp.lifecycle_state === "final_qa") return { state: "in_qa", ...start };
    return { state: "not_ready", questions, notDone, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)} and went past final QA without a sign-off.` };
  }
  if (!STARTABLE.includes(rfp.lifecycle_state)) {
    return { state: "not_ready", questions, notDone, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)}. Final QA starts once drafting has.` };
  }
  if (questions === 0 || notDone > 0) return { state: "not_ready", questions, notDone, reason: notDoneWords({ questions, done }) };
  return { state: "ready", questions };
}
