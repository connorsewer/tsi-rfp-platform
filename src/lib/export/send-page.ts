import type { Db } from "@/lib/domain/db";
import { finalQaStatus } from "@/lib/export/final-qa";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { sendChecksAtApproval } from "@/lib/export/send-rules";
import { blocksSubmission, latestAuthorization, latestReceipt, submissionChecklist } from "@/lib/export/submission";
import { openWork, stopping, type OpenWork } from "@/lib/rfp/open-work";
import { finalQaWords, placeOf } from "@/lib/rfp/open-work-places";

/** One thing that stops the send: what is wrong, in one line, and where a person fixes it. */
export interface SendStop {
  key: string;
  problem: string;
  place: { href: string; words: string } | null;
}

const toConfirm = (stage: string, status: OpenWork["facts"]["draftChecks"]) => `${stage} checks to confirm: ${status.open.map((c) => c.label.split(":")[0].toLowerCase()).join(", ")}.`;

/**
 * Design (S5a): a stop row says what is wrong, not what should be true. The Checklist row's detail says it
 * for most checks; the portal checks' details lean on the row's title there, so here they name themselves.
 */
function problemOf(key: string, detail: string, facts: OpenWork["facts"]): string {
  if (key === "draft_checks") return toConfirm("Draft", facts.draftChecks);
  if (key === "review_checks") return toConfirm("Review", facts.reviewChecks);
  if (key === "addenda_read") return "Nobody has said the buyer updates (addenda) were read.";
  if (key === "submit_checks") return sendChecksAtApproval() ? "The submission instructions are not read yet." : toConfirm("Submit", facts.submit);
  return detail;
}

/**
 * S5a (D-481 step 4). The head of the Send page: what stops the send, each with its place, read from the
 * Checklist's blocking rows (which read open work, so the two can never disagree); whether a person has
 * authorized the send; and whether its receipt is on record. Signet never sends: these only point to the acts.
 */
export function sendPage(db: Db, rfp_id: string, now: Date = new Date()) {
  const qaWords = finalQaWords(finalQaStatus(db, rfp_id).state, qaStartsItself());
  const work = openWork(db, rfp_id, now);
  // In the order the work happens (open work's).
  const order = stopping(work, "send").map((i) => i.check);
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  const stops: SendStop[] = submissionChecklist(db, rfp_id, now)
    .filter(blocksSubmission)
    .sort((a, b) => rank(a.key) - rank(b.key))
    .map((i) => ({ key: i.key, problem: problemOf(i.key, i.detail, work.facts), place: placeOf(rfp_id, i.key, i.key === "final_qa" ? qaWords : undefined) }));
  return { stops, authorized: !!latestAuthorization(db, rfp_id), received: !!latestReceipt(db, rfp_id) };
}
export type SendPage = ReturnType<typeof sendPage>;
