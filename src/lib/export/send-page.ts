import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { rfp_opportunities } from "@/lib/domain/schema";
import { finalQaStatus, waitsOnQuestions } from "@/lib/export/final-qa";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { sendChecksAtApproval } from "@/lib/export/send-rules";
import { blocksSubmission, latestAuthorization, latestReceipt, refList, submissionChecklist } from "@/lib/export/submission";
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
 * S-34: one row per fact. An undecided gate is said once, on the gates row, so the mandatory row names
 * only the other open requirements.
 */
export function mandatoryWords(blocking: { id: string; ref: string }[], undecidedGates: Set<string>): string {
  const others = blocking.filter((r) => !undecidedGates.has(r.id));
  const requirements = (n: number) => (n === 1 ? "1 mandatory requirement" : `${n} mandatory requirements`);
  if (others.length === blocking.length) return `${requirements(others.length)} still open: ${refList(others.map((r) => r.ref))}.`;
  if (others.length === 0) return "Each mandatory requirement still open is an undecided gate, listed on the gates row.";
  return `${requirements(others.length)} still open besides the undecided gates: ${refList(others.map((r) => r.ref))}.`;
}

/** What the stop rows are seen beside: the other stops on the list, and the RFP's lifecycle state. */
interface Beside {
  stops: Set<string>;
  state: RfpLifecycleState | null;
}

/**
 * Design (S5a): a stop row says what is wrong, not what should be true. The Checklist row's detail says it
 * for most checks; the portal checks' details lean on the row's title there, so here they name themselves.
 *
 * S-34: on this list each fact is said once. The Checklist keeps each row's whole text, so Ask (which reads
 * the Checklist) can quote any row on its own; this list, read top to bottom, leaves out what a row beside it says.
 */
function problemOf(key: string, detail: string, facts: OpenWork["facts"], beside: Beside): string {
  // The questions row says how many are not done. Only that reason is left out: a lifecycle reason
  // ("went past final QA without a sign-off") stays.
  if (key === "final_qa" && beside.stops.has("questions_approved") && beside.state && waitsOnQuestions(beside.state, facts.qa)) return "Final QA is not started.";
  if (key === "compliance_matrix" && beside.stops.has("open_gates") && facts.mandatory.matrix.blocking.length > 0)
    return mandatoryWords(facts.mandatory.matrix.blocking, new Set(facts.gates.ids));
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
  const blocking = submissionChecklist(db, rfp_id, now)
    .filter(blocksSubmission)
    .sort((a, b) => rank(a.key) - rank(b.key));
  const state = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.state ?? null;
  const beside: Beside = { stops: new Set(blocking.map((i) => i.key)), state };
  const stops: SendStop[] = blocking.map((i) => ({ key: i.key, problem: problemOf(i.key, i.detail, work.facts, beside), place: placeOf(rfp_id, i.key, i.key === "final_qa" ? qaWords : undefined) }));
  return { stops, authorized: !!latestAuthorization(db, rfp_id), received: !!latestReceipt(db, rfp_id) };
}
export type SendPage = ReturnType<typeof sendPage>;
