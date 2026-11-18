import { policy } from "@/config/policy";

/**
 * D-529 (B11 to B14). Send lists what was checked at approval, not every answer again: an
 * approved version is listed only when the checks never read it or its cited Library text changed
 * after approval. One Submit check, "Submission instructions read", and an unread addendum are listed;
 * the other portal checks stay on Files and checks. The pricing and signed-form rows go: a form the
 * buyer sent is a required file, with its own row. D-545: nothing on the list stops the send.
 *
 * On since 18 Nov (`policy.submission.checks_at_approval`, Connor). Env `SEND_CHECKS=all` turns it off,
 * and Send lists every portal check and both form rows as before.
 */
export function sendChecksAtApproval(): boolean {
  const env = process.env.SEND_CHECKS?.trim();
  return env === "at_approval" || (env !== "all" && policy.submission.checks_at_approval.value);
}

/** B11: the one Submit check that stops the send, and the one Review check (B10: an unread addendum). */
export const SUBMIT_CHECK = "submission_instructions_checked" as const;
export const ADDENDA_CHECK = "addenda_checked" as const;
