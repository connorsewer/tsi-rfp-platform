import { tiedRequirementIds } from "@/lib/exhibits/read";
import { doneCounts } from "@/lib/review/question-done";
import { CLOSED_STATES, span, states } from "@/lib/rfp/lifecycle";
import { count } from "@/lib/format/count";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "./paths";
import { stageRefusal } from "@/lib/ingest/stage-checks";
import { mandatoryOpen, openWorkReads, portalChecks, questionsNotDone } from "@/lib/rfp/open-work-kinds";
import { rfpIs } from "@/lib/rfp/state-words";
import { qaStartable, qaStartsItself } from "./final-qa-start";

/**
 * Final QA (Nikki's "draft completion" stage). Once every question is done (D-480), a person
 * starts final QA, which moves the RFP to `final_qa`; a person then signs it off with a
 * note. The RFP stays at `final_qa` after sign-off: authorizing the submission is what
 * moves it on. Both acts are append-only events that name the person.
 */

/**
 * The questions with no draft yet, counted the way Draft's list counts "to draft" (filterOf): no
 * answer or one not started, and a File upload question with an empty slot. Final QA's gate names
 * this count when it is above zero, so its link goes to Draft, not to an empty To approve.
 */
export function questionsNotDrafted(db: Db, rfp_id: string): number {
  const questions = db
    .select({ id: requirements.requirement_id, type: requirements.response_type })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  const latest = latestResponses(db, rfp_id);
  const filled = tiedRequirementIds(db, rfp_id);
  return questions.filter((q) => (q.type === "file_upload" ? !filled.has(q.id) : !latest.has(q.id) || latest.get(q.id)!.status === "not_started")).length;
}

export { qaStartable } from "./final-qa-start";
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
  return !qaStartable(state) && !AFTER_START.includes(state);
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
  if (!qaStartable(rfp.lifecycle_state)) {
    return { state: "not_ready", questions, notDone, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)}. Final QA starts once drafting has.` };
  }
  if (questions === 0) return { state: "not_ready", questions, notDone, reason: "No questions have been extracted yet, so there is nothing to check." };
  if (notDone > 0) return { state: "not_ready", questions, notDone, reason: `${notDone} of ${count(questions, "question")} ${notDone === 1 ? "is" : "are"} not done yet.` };
  return { state: "ready", questions };
}

export type FinalQaResult = { ok: true; status: FinalQaStatus } | { ok: false; error: string };

/**
 * A person starts final QA. Refused until every question is done (D-480),
 * the same rule as the checklist's "Every question is done".
 */
export function startFinalQa(db: Db, input: { rfp_id: string; started_by: string; note?: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const started_by = input.started_by.trim();
  if (!started_by) return { ok: false, error: "Name the person starting final QA." };
  const status = finalQaStatus(db, input.rfp_id);
  if (status.state === "in_qa" || status.state === "signed_off") return { ok: false, error: status.state === "in_qa" ? "Final QA has already started." : "Final QA is already signed off." };
  if (status.state === "not_ready") return { ok: false, error: `${status.reason} Final QA starts when every question is done.` };
  // D-151: the portal's questionnaire and upload sections were read against the draft. D-528 (B16): with final QA starting by itself, they stop the send instead.
  if (!qaStartsItself()) {
    const draftChecks = stageRefusal(portalChecks(openWorkReads(db, input.rfp_id, new Date()), "draft"));
    if (draftChecks) return { ok: false, error: draftChecks };
  }

  db.update(rfp_opportunities).set({ lifecycle_state: "final_qa", updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "final_qa.started",
    actor_id: started_by,
    actor_type: "user",
    correlation_id: `final-qa-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "final_qa",
    reason: input.note?.trim() || null,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { questions: status.questions },
  });
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}

/**
 * Why final QA can't be signed off now, in the sign-off's own words, or null when it can: the RFP is in final QA and not
 * signed off, every question is still done, the Review checks are confirmed and no mandatory row is open on the compliance
 * matrix. The sign-off asks it, and so does its always-human card on Ask, so the card offers only what the page does.
 */
export function signOffRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  if (rfp.state !== "final_qa") return `This RFP is ${rfpIs(rfp.state)}. Sign-off happens in final QA.`;
  if (finalQaStatus(db, rfp_id).state === "signed_off") return "Final QA is already signed off.";
  // D-481: the sign-off refuses for exactly the open-work kinds that stop it, in its own words.
  const reads = openWorkReads(db, rfp_id, new Date());
  const { questions, done } = questionsNotDone(reads);
  const notDone = questions - done;
  if (notDone > 0) return `${notDone} of ${count(questions, "question")} ${notDone === 1 ? "is" : "are"} no longer done: an answer changed or a file came off during final QA. Approve or attach ${notDone === 1 ? "it" : "them"} again, then sign off.`;
  // D-528 (B15, B16): with final QA starting by itself, the Review checks and open mandatory rows stop the send, not the sign-off.
  if (qaStartsItself()) return null;
  // D-151: Q&A, addenda and the portal's own limits were checked before the sign-off.
  const reviewChecks = stageRefusal(portalChecks(reads, "review"));
  if (reviewChecks) return reviewChecks;
  // D-030: every mandatory requirement has to show where the response meets it.
  const { blocking } = mandatoryOpen(reads).matrix;
  if (blocking.length > 0) {
    const refs = blocking.slice(0, 5).map((r) => r.ref).join(", ");
    return `The list of mandatory requirements has ${count(blocking.length, "open row")} (${refs}${blocking.length > 5 ? ", ..." : ""}). Close ${blocking.length === 1 ? "it" : "them"}, then sign off.`;
  }
  return null;
}

/**
 * A person signs final QA off with a note saying what they checked. Only from final QA,
 * and only while every question is still done: an edit during QA reopens that
 * question, and the sign-off waits for it. The RFP stays at final_qa.
 */
export function signOffFinalQa(db: Db, input: { rfp_id: string; signed_off_by: string; note: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const signed_off_by = input.signed_off_by.trim();
  if (!signed_off_by) return { ok: false, error: "Name the person signing off." };
  const note = input.note.trim();
  // D-528 (B10): with final QA starting by itself, the note is optional.
  if (!note && !qaStartsItself()) return { ok: false, error: "Say what final QA checked. The note stays on the record." };
  const refused = signOffRefusal(db, input.rfp_id);
  if (refused) return { ok: false, error: refused };
  const status = finalQaStatus(db, input.rfp_id);
  const { questions } = doneCounts(db, input.rfp_id);

  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "final_qa.signed_off",
    actor_id: signed_off_by,
    actor_type: "user",
    correlation_id: `final-qa-${input.rfp_id}`,
    previous_state: "final_qa",
    new_state: "final_qa",
    reason: note || null,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { questions, started_by: status.state === "in_qa" ? status.started_by : null },
  });
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}
