import type { Db } from "@/lib/domain/db";
import { finalQaStatus } from "@/lib/export/final-qa";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { blocksSubmission, latestAuthorization, latestReceipt, submissionChecklist } from "@/lib/export/submission";
import { openWork, stopping } from "@/lib/rfp/open-work";
import { finalQaWords, placeOf } from "@/lib/rfp/open-work-places";

/** One thing that stops the send: the Checklist row's own words, and where a person does it. */
export interface SendStop {
  key: string;
  label: string;
  detail: string;
  place: { href: string; words: string } | null;
}

/**
 * S5a (D-481 step 4). The head of the Send page: what stops the send, each with its place, read from the
 * Checklist's blocking rows (which read open work, so the two can never disagree); whether a person has
 * authorized the send; and whether its receipt is on record. Signet never sends: these only point to the acts.
 */
export function sendPage(db: Db, rfp_id: string, now: Date = new Date()) {
  const qaWords = finalQaWords(finalQaStatus(db, rfp_id).state, qaStartsItself());
  // In the order the work happens (open work's), each in its Checklist row's words.
  const rows = submissionChecklist(db, rfp_id, now).filter(blocksSubmission);
  const order = stopping(openWork(db, rfp_id, now), "send").map((i) => i.check);
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  const stops: SendStop[] = rows
    .sort((a, b) => rank(a.key) - rank(b.key))
    .map((i) => ({ key: i.key, label: i.label, detail: i.detail, place: placeOf(rfp_id, i.key, i.key === "final_qa" ? qaWords : undefined) }));
  return { stops, authorized: !!latestAuthorization(db, rfp_id), received: !!latestReceipt(db, rfp_id) };
}
export type SendPage = ReturnType<typeof sendPage>;
