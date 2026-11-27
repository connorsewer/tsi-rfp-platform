import { doneCounts } from "@/lib/review/question-done";
import { CLOSED_STATES, isDone, span, states } from "@/lib/rfp/lifecycle";
import { count } from "@/lib/format/count";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "./paths";
import { openWork, stopping, type OpenWorkStop } from "@/lib/rfp/open-work";
import { rfpIs } from "@/lib/rfp/state-words";
import { qaStartable } from "./final-qa-start";

/**
 * Final QA (Nikki's "draft completion" stage). A person starts final QA, which moves the RFP to
 * `final_qa`, and signs it off, with a note if they want one. D-545: neither waits on anything; each
 * records what was still open. The RFP stays at `final_qa` after sign-off: authorizing the submission
 * is what moves it on. Both acts are append-only events that name the person.
 */

export { qaStartable } from "./final-qa-start";
/** A sign-off counts from final QA on. */
// Every closed state but a pass: a passed RFP never reached drafting, so it reads as before it.
const AFTER_START: readonly RfpLifecycleState[] = [...span("final_qa", "awaiting_outcome"), ...states(CLOSED_STATES).filter((s) => s !== "no_pursue_closed")];

export type FinalQaStatus =
  /** `past`: the RFP moved on past final QA with no sign-off, and is not done, so a sign-off can still go on the record (S-34, D-545). */
  | { state: "not_ready"; questions: number; notDone: number; reason: string; past?: true }
  | { state: "ready"; questions: number }
  | { state: "in_qa"; started_by: string | null; started_at: string | null }
  | { state: "signed_off"; started_by: string | null; started_at: string | null; signed_off_by: string; signed_off_at: string; note: string | null };

/**
 * S-34: whether a not-ready final QA waits only on questions that are not done, by the same tests `finalQaStatus` runs in
 * the same order. Its reason then repeats the questions row, so the Send list leaves it out; a lifecycle reason stays.
 */
export function waitsOnQuestions(state: RfpLifecycleState, status: FinalQaStatus): boolean {
  return status.state === "not_ready" && !AFTER_START.includes(state) && qaStartable(state) && status.questions > 0 && status.notDone > 0;
}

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
    return { state: "not_ready", questions, notDone, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)} and went past final QA without a sign-off.`, ...(isDone(rfp.lifecycle_state) ? {} : { past: true as const }) };
  }
  if (!qaStartable(rfp.lifecycle_state)) {
    return { state: "not_ready", questions, notDone, reason: `This RFP is ${rfpIs(rfp.lifecycle_state)}.` };
  }
  if (questions === 0) return { state: "not_ready", questions, notDone, reason: "No questions have been extracted yet, so there is nothing to check." };
  if (notDone > 0) return { state: "not_ready", questions, notDone, reason: `${notDone} of ${count(questions, "question")} ${notDone === 1 ? "is" : "are"} not done yet.` };
  return { state: "ready", questions };
}

export type FinalQaResult = { ok: true; status: FinalQaStatus } | { ok: false; error: string };

/** What was still open at a final QA step, as its event keeps it (D-545): open work's items for that step, never a gate. */
function openAt(db: Db, rfp_id: string, step: OpenWorkStop): { check: string; refs: string[] }[] {
  return stopping(openWork(db, rfp_id), step).map((i) => ({ check: i.check, refs: i.refs }));
}

/**
 * Why final QA can't start, or null. D-545: final QA is a record, so it is refused only where a start would record
 * nothing new: started or signed off already, a sent or closed RFP, or one past final QA. Ask's card asks the same.
 */
export function startRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  const status = finalQaStatus(db, rfp_id);
  if (status.state === "in_qa") return "Final QA has already started.";
  if (status.state === "signed_off") return "Final QA is already signed off.";
  if (isDone(rfp.state)) return `This RFP is ${rfpIs(rfp.state)}, so final QA is not started for it.`;
  if (AFTER_START.includes(rfp.state)) return `This RFP is ${rfpIs(rfp.state)}, past final QA. A sign-off can still go on the record.`;
  return null;
}

/**
 * Which final QA acts are offered (D-545), the same on the page and in Ask: Start wherever the server takes it, and Sign
 * off in final QA, or before it when Start is not offered (a sign-off made outside Signet, recorded past the start).
 * The page shows one press, so `sign_off` gives way to Start; `record_sign_off` is every sign-off the server takes, which
 * Ask offers beside Start (a sign-off may happen outside Signet at any point).
 */
export function finalQaOffers(db: Db, rfp_id: string, state: FinalQaStatus["state"]): { start: boolean; sign_off: boolean; record_sign_off: boolean } {
  const record_sign_off = signOffRefusal(db, rfp_id) === null;
  const start = (state === "not_ready" || state === "ready") && startRefusal(db, rfp_id) === null;
  const sign_off = (state === "in_qa" || (state === "not_ready" && !start)) && record_sign_off;
  return { start, sign_off, record_sign_off };
}

/** Moves the RFP to final QA under this person's name, with what was still open then. */
function recordStart(db: Db, rfp: { rfp_id: string; lifecycle_state: RfpLifecycleState }, started_by: string, reason: string | null): void {
  const { questions } = doneCounts(db, rfp.rfp_id);
  const open = openAt(db, rfp.rfp_id, "final_qa_start");
  db.update(rfp_opportunities).set({ lifecycle_state: "final_qa", updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
  recordEvent(db, {
    rfp_id: rfp.rfp_id,
    event_type: "final_qa.started",
    actor_id: started_by,
    actor_type: "user",
    correlation_id: `final-qa-${rfp.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "final_qa",
    reason,
    related_object_type: "rfp_opportunity",
    related_object_id: rfp.rfp_id,
    metadata: { questions, open },
  });
}

/**
 * A person starts final QA, from any open state before it (D-545: Connor's rule that nothing stops a bid). Questions
 * not done and checks not confirmed are recorded on the event, not refused: the person may know more than Signet does.
 */
export function startFinalQa(db: Db, input: { rfp_id: string; started_by: string; note?: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const started_by = input.started_by.trim();
  if (!started_by) return { ok: false, error: "Name the person starting final QA." };
  const refused = startRefusal(db, input.rfp_id);
  if (refused) return { ok: false, error: refused };
  recordStart(db, rfp, started_by, input.note?.trim() || null);
  return { ok: true, status: finalQaStatus(db, input.rfp_id) };
}

/**
 * Why final QA can't be signed off, or null when it can. D-545: only a sent or closed RFP, or a sign-off already on
 * record. Open work never refuses it; the sign-off records it. Ask's always-human card asks the same, so it offers what
 * the page does.
 */
export function signOffRefusal(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "No such RFP.";
  if (isDone(rfp.state)) return `This RFP is ${rfpIs(rfp.state)}, so final QA is not signed off for it.`;
  if (finalQaStatus(db, rfp_id).state === "signed_off") return "Final QA is already signed off.";
  return null;
}

/**
 * A person signs final QA off, with a note if they want one (D-545). From before final QA, the same act starts it
 * first under the same name, so a sign-off made outside Signet can be recorded in one press. What was still open is
 * kept on the event. The RFP stays at final_qa, or where it was if it is already past it.
 */
export function signOffFinalQa(db: Db, input: { rfp_id: string; signed_off_by: string; note: string }): FinalQaResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const signed_off_by = input.signed_off_by.trim();
  if (!signed_off_by) return { ok: false, error: "Name the person signing off." };
  const refused = signOffRefusal(db, input.rfp_id);
  if (refused) return { ok: false, error: refused };
  const note = input.note.trim();
  return db.transaction(() => {
    const before = finalQaStatus(db, input.rfp_id);
    const startsHere = !AFTER_START.includes(rfp.lifecycle_state);
    if (startsHere) recordStart(db, rfp, signed_off_by, STARTED_WITH_SIGN_OFF);
    const { questions } = doneCounts(db, input.rfp_id);
    const state = startsHere ? "final_qa" : rfp.lifecycle_state;
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "final_qa.signed_off",
      actor_id: signed_off_by,
      actor_type: "user",
      correlation_id: `final-qa-${input.rfp_id}`,
      previous_state: state,
      new_state: state,
      reason: note || null,
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      metadata: { questions, started_by: before.state === "in_qa" ? before.started_by : startsHere ? signed_off_by : null, open: openAt(db, input.rfp_id, "sign_off") },
    });
    return { ok: true as const, status: finalQaStatus(db, input.rfp_id) };
  });
}

/** The reason a start made by the sign-off itself carries, which Activity shows. */
export const STARTED_WITH_SIGN_OFF = "Started with the sign-off.";
