import { instantMs } from "@/lib/time/zone";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { rfp_opportunities } from "@/lib/domain/schema";
import { transition } from "@/lib/decide/context";
import { closeRfp, type CloseResult } from "./close";
import { AWAITING_STATES, isDone } from "./lifecycle";
import { PAST_DEADLINE_CHOICES, type PastDeadlineChoice } from "./past-deadline-choices";

/**
 * The deadline passed and the app still has the RFP as work (D-088). A person says what
 * happened, so the RFP stops asking for fields, gates and answers nobody will write:
 * it went out (awaiting the outcome), TSI withdrew, or TSI never bid. The last two are
 * ordinary hand closes, so Reopen undoes them.
 */
export { PAST_DEADLINE_CHOICES, type PastDeadlineChoice } from "./past-deadline-choices";

/** Open, with a submission deadline already behind us. */
export function pastDeadline(rfp: { lifecycle_state: string; submission_deadline: string | null; submission_timezone?: string | null }, now: Date): boolean {
  if (isDone(rfp.lifecycle_state) || !rfp.submission_deadline) return false;
  const due = instantMs(rfp.submission_deadline, rfp.submission_timezone);
  return Number.isFinite(due) && due < now.getTime();
}

/**
 * D-581: whether the bid's receipt is its next step, by Today's own two tests: marked sent and waiting on the receipt
 * (AWAITING_STATES, Today's receipt act), or open past its deadline (`pastDeadline`, Today's "Did this go out?"). A
 * closed, no-bid or withdrawn bid, or one with no deadline, never is. Today's CRM case (D-497) is left out: it needs
 * the CRM's word, and a bid it names is past nothing yet.
 */
export function receiptIsNext(rfp: { lifecycle_state: string; submission_deadline: string | null; submission_timezone?: string | null }, now: Date): boolean {
  return AWAITING_STATES.has(rfp.lifecycle_state) || pastDeadline(rfp, now);
}

export function settlePastDeadline(db: Db, input: { rfp_id: string; choice: string; note: string; actor_id: string }, now: Date = new Date()): CloseResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const choice = input.choice as PastDeadlineChoice;
  if (!(choice in PAST_DEADLINE_CHOICES)) return { ok: false, message: "Choose what happened." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isDone(rfp.lifecycle_state)) return { ok: false, message: "This RFP is already sent or closed." };
  const note = input.note.trim();
  const reason = [PAST_DEADLINE_CHOICES[choice], note].filter(Boolean).join(": ");

  if (choice === "withdrawn") return closeRfp(db, { rfp_id: rfp.rfp_id, reason: "withdrawn", note: note || (pastDeadline(rfp, now) ? "The deadline passed." : "Before the deadline."), actor_id: input.actor_id });

  const to: RfpLifecycleState = choice === "sent" ? "awaiting_outcome" : "no_pursue_closed";
  try {
    transition(db, {
      rfp_id: rfp.rfp_id,
      from: rfp.lifecycle_state,
      to,
      correlation_id: rfp.rfp_id,
      actor_id: input.actor_id,
      actor_type: "user",
      reason,
      // A no-bid is a hand close (Reopen finds it); "it went out" was sent outside the app.
      metadata: choice === "sent" ? { past_deadline: choice, sent_outside_app: true } : { by_hand: true, past_deadline: choice, note: note || null },
      patch: { blocker: null, ...(choice === "sent" ? { submission_state: "confirmed" as const } : {}) },
    });
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  return {
    ok: true,
    message: choice === "sent" ? "Marked as sent. Record the outcome from Debrief when you hear." : "Closed as not bid. Reopen it from the RFP if that was a mistake.",
  };
}
