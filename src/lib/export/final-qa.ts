import { tiedRequirementIds } from "@/lib/exhibits/read";
import { destinations, pointsToForm } from "@/lib/extract/destinations";
import { count } from "@/lib/format/count";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { complianceMatrix } from "./compliance-matrix";
import { recordEvent } from "./paths";
import { MoveRefused, transition } from "@/lib/decide/context";
import { stageRefusal, stageStatus } from "@/lib/ingest/stage-checks";
import { rfpIs } from "@/lib/rfp/state-words";

/**
 * Final QA (Nikki's "draft completion" stage). Once every question is approved, a person
 * starts final QA, which moves the RFP to `final_qa`; a person then signs it off with a
 * note. The RFP stays at `final_qa` after sign-off: authorizing the submission is what
 * moves it on. Both acts are append-only events that name the person.
 */

/**
 * Questions and the ones without an approved latest version: the rule the submission checklist uses.
 * D-222: a File upload question with an exhibit in its slot is done; an empty slot stays open.
 */
export function questionApproval(db: Db, rfp_id: string): { questions: number; unapproved: number } {
  const questions = db
    .select({ id: requirements.requirement_id, type: requirements.response_type })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  const approved = latestResponses(db, rfp_id, { approvedOnly: true });
  const filled = tiedRequirementIds(db, rfp_id);
  // D-426: one a person sent to the buyer's form prints a pointer, not an answer; with its form tied as an exhibit it is done, as a File upload is.
  const places = destinations(db, rfp_id);
  return { questions: questions.length, unapproved: questions.filter((q) => !approved.has(q.id) && !((q.type === "file_upload" || pointsToForm(places.get(q.id))) && filled.has(q.id))).length };
}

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

/** Final QA can start from here: drafting and the review states before it. */
const STARTABLE: readonly RfpLifecycleState[] = ["drafting", "owner_review", "domain_review"];
/** Final QA starts from this state once every question is approved. */
export function qaStartable(state: RfpLifecycleState): boolean {
  return STARTABLE.includes(state);
}
/** A sign-off counts from final QA on. */
const AFTER_START: readonly RfpLifecycleState[] = ["final_qa", "submission_ready", "submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"];

export type FinalQaStatus =
  | { state: "not_ready"; questions: number; unapproved: number; reason: string }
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
  const { questions, unapproved } = questionApproval(db, rfp_id);
  if (!rfp) return { state: "not_ready", questions, unapproved, reason: "No such RFP." };

  if (AFTER_START.includes(rfp.lifecycle_state)) {
    const { started, signedOff } = qaEvents(db, rfp_id);
    const start = { started_by: started?.actor_id ?? null, started_at: started?.event_at ?? null };
    if (signedOff) return { state: "signed_off", ...start, signed_off_by: signedOff.actor_id, signed_off_at: signedOff.event_at, note: signedOff.reason };
    if (rfp.lifecycle_state === "final_qa") return { state: "in_qa", ...start };
    return { state: "not_ready", questions, unapproved, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)} and went past final QA without a sign-off.` };
  }
  if (!STARTABLE.includes(rfp.lifecycle_state)) {
    return { state: "not_ready", questions, unapproved, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)}. Final QA starts once drafting has.` };
  }
  if (questions === 0) return { state: "not_ready", questions, unapproved, reason: "No questions have been extracted yet, so there is nothing to check." };
  if (unapproved > 0) return { state: "not_ready", questions, unapproved, reason: `${unapproved} of ${count(questions, "question")} ${unapproved === 1 ? "has" : "have"} no approved answer.` };
  return { state: "ready", questions };
}

export type FinalQaResult = { ok: true; status: FinalQaStatus } | { ok: false; error: string };

/**
 * A person starts final QA. Refused until every question's latest answer is approved,
 * the same rule as the checklist's "Every question is approved".
 */
export function startFinalQa(db: Db, input: { rfp_id: string; started_by: string; note?: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const started_by = input.started_by.trim();
  if (!started_by) return { ok: false, error: "Name the person starting final QA." };
  const status = finalQaStatus(db, input.rfp_id);
  if (status.state === "in_qa" || status.state === "signed_off") return { ok: false, error: status.state === "in_qa" ? "Final QA has already started." : "Final QA is already signed off." };
  if (status.state === "not_ready") return { ok: false, error: `${status.reason} Final QA starts when every answer is approved.` };
  // D-151: the portal's questionnaire and upload sections were read against the draft.
  const draftChecks = stageRefusal(stageStatus(db, input.rfp_id, "draft"));
  if (draftChecks) return { ok: false, error: draftChecks };

  // D-437: the stage move and its own event in one write, so one press makes one Activity line.
  try {
    transition(db, {
      move: "final_qa",
      rfp_id: input.rfp_id,
      from: rfp.lifecycle_state,
      to: "final_qa",
      correlation_id: `final-qa-${input.rfp_id}`,
      actor_id: started_by,
      actor_type: "user",
      reason: input.note?.trim() || null,
      metadata: { questions: status.questions },
      event: { event_type: "final_qa.started", related_object_type: "rfp_opportunity", related_object_id: input.rfp_id },
    });
  } catch (e) {
    if (e instanceof MoveRefused) return { ok: false, error: e.message };
    throw e;
  }
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}

/**
 * Why final QA can't be signed off now, in the sign-off's own words, or null when it can: the RFP is in final QA and not
 * signed off, every question is still approved, the Review checks are confirmed and no mandatory row is open on the compliance
 * matrix. The sign-off asks it, and so does its always-human card on Ask, so the card offers only what the page does.
 */
export function signOffRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  if (rfp.state !== "final_qa") return `This RFP is ${rfpIs(rfp.state)}. Sign-off happens in final QA.`;
  if (finalQaStatus(db, rfp_id).state === "signed_off") return "Final QA is already signed off.";
  const { questions, unapproved } = questionApproval(db, rfp_id);
  if (unapproved > 0) return `${unapproved} of ${count(questions, "question")} lost ${unapproved === 1 ? "its" : "their"} approval during final QA. Approve ${unapproved === 1 ? "it" : "them"} again, then sign off.`;
  // D-151: Q&A, addenda and the portal's own limits were checked before the sign-off.
  const reviewChecks = stageRefusal(stageStatus(db, rfp_id, "review"));
  if (reviewChecks) return reviewChecks;
  // D-030: every mandatory requirement has to show where the response meets it.
  const { blocking } = complianceMatrix(db, rfp_id);
  if (blocking.length > 0) {
    const refs = blocking.slice(0, 5).map((r) => r.ref).join(", ");
    return `The list of mandatory requirements has ${count(blocking.length, "open row")} (${refs}${blocking.length > 5 ? ", ..." : ""}). Close ${blocking.length === 1 ? "it" : "them"}, then sign off.`;
  }
  return null;
}

/**
 * A person signs final QA off with a note saying what they checked. Only from final QA,
 * and only while every question is still approved: an edit during QA reopens that
 * question, and the sign-off waits for it. The RFP stays at final_qa.
 */
export function signOffFinalQa(db: Db, input: { rfp_id: string; signed_off_by: string; note: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const signed_off_by = input.signed_off_by.trim();
  if (!signed_off_by) return { ok: false, error: "Name the person signing off." };
  const note = input.note.trim();
  if (!note) return { ok: false, error: "Say what final QA checked. The note stays on the record." };
  const refused = signOffRefusal(db, input.rfp_id);
  if (refused) return { ok: false, error: refused };
  const status = finalQaStatus(db, input.rfp_id);
  const { questions } = questionApproval(db, input.rfp_id);

  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "final_qa.signed_off",
    actor_id: signed_off_by,
    actor_type: "user",
    correlation_id: `final-qa-${input.rfp_id}`,
    previous_state: "final_qa",
    new_state: "final_qa",
    reason: note,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { questions, started_by: status.state === "in_qa" ? status.started_by : null },
  });
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}
