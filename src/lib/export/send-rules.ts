import { policy } from "@/config/policy";

/**
 * D-529 (B11 to B14). The send reads what was checked at approval, not every answer again: an
 * approved version stops it only when the checks never read it or its cited Library text changed
 * after approval. One Submit check, "Submission instructions read", and an unread addendum stop it;
 * the other portal checks stay on Files and checks. The pricing and signed-form rows go: a form the
 * buyer sent is a required file, and its own row stops the send. No written condition passes a [To confirm] blank.
 *
 * Off (`policy.submission.checks_at_approval`, on since Connor's go on 18 Nov; env `SEND_CHECKS=at_approval` turns it on,
 * `all` keeps it off), every portal check and both
 * form rows stop the send as before, and a condition can pass a blank.
 */
export function sendChecksAtApproval(): boolean {
  const env = process.env.SEND_CHECKS?.trim();
  return env === "at_approval" || (env !== "all" && policy.submission.checks_at_approval.value);
}

/** B11: the one Submit check that stops the send, and the one Review check (B10: an unread addendum). */
export const SUBMIT_CHECK = "submission_instructions_checked" as const;
export const ADDENDA_CHECK = "addenda_checked" as const;
