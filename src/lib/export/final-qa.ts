import { tiedRequirementIds } from "@/lib/exhibits/read";
import { doneCounts } from "@/lib/review/question-done";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "./paths";
import { refusalFor } from "@/lib/rfp/open-work";
import { finalQaStatus, qaStartable, type FinalQaStatus } from "@/lib/rfp/final-qa-status";
import { rfpIs } from "@/lib/rfp/state-words";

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
  // The RFP's own state first: Final QA starts from drafting through domain review.
  if (status.state === "not_ready" && !qaStartable(rfp.lifecycle_state)) return { ok: false, error: `${status.reason} Final QA starts when every question is done.` };
  // D-481: then the open work that holds the start back (every question done, the D-151 Draft checks).
  const refused = refusalFor(db, input.rfp_id, "final_qa_start");
  if (refused) return { ok: false, error: refused };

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
  // D-481: the open work that holds the sign-off back (every question still done, the D-151 Review checks, D-030).
  return refusalFor(db, rfp_id, "sign_off");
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
  if (!note) return { ok: false, error: "Say what final QA checked. The note stays on the record." };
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
    reason: note,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { questions, started_by: status.state === "in_qa" ? status.started_by : null },
  });
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}
