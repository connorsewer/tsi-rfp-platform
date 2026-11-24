"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { markReminder } from "@/lib/export/reminders";
import { writer } from "@/lib/shell/me";
import { hiddenRfp } from "@/lib/shell/missing";

/**
 * Submit's acts, defined once in `lib/export/submission-actions.ts`. Final
 * QA's sign-off, an instruction's place, "no forms required" and the outcome are a person's word;
 * starting final QA, reading the response again and suggesting places go on a card from Ask.
 */
export interface SubmissionActionResult {
  ok: boolean;
  message: string;
}

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();
const lines = (value: FormDataEntryValue | null) =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** Final QA, start: allowed once every question is done. Moves the RFP to final_qa and starts the two reads (D-119, D-121). */
export const submitStartFinalQa = serverAction("final_qa_start", (rfp_id: string, formData: FormData) => ({ rfp_id, note: text(formData, "note") }));

/** D-119: read the whole response again, after edits or when the last read didn't finish. */
export const readResponseAgain = serverAction("response_read_again", (rfp_id: string) => ({ rfp_id }));

/** D-121: suggest where each open instruction on the compliance matrix is met. */
export const suggestPlacementsAction = serverAction("placements_suggest", (rfp_id: string) => ({ rfp_id }));

/** Final QA, sign-off with a note. The RFP stays at final_qa until the submission is authorized. */
export const submitSignOffFinalQa = serverAction("final_qa_sign_off", (rfp_id: string, formData: FormData) => ({ rfp_id, note: text(formData, "note") }));

/** submit.md "Authorize the submission". On the line (D-181), defined in `lib/export/submission-actions.ts`. */
export const submitAuthorization = serverAction("submission_authorize", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  submission_method: text(formData, "submission_method"),
  rationale: text(formData, "rationale"),
  conditions: lines(formData.get("conditions")),
  package_version: text(formData, "package_version"),
}));

/** Evidence of a submission a person made elsewhere. On the line (D-181). */
export const submitReceipt = serverAction("submission_record_receipt", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  submission_method: text(formData, "submission_method"),
  confirmation_type: text(formData, "confirmation_type"),
  confirmation_identifier: text(formData, "confirmation_identifier"),
  evidence_references: lines(formData.get("evidence_references")),
}));

/** D-572: takes a receipt back; with no receipt named, the newest (the toast's Undo right after Record receipt). */
export const takeBackReceiptAction = serverAction("submission_receipt_take_back", (rfp_id: string, receipt_id?: string) => ({ rfp_id, ...(receipt_id ? { receipt_id } : {}) }));
/** D-572: the take-back's Undo. */
export const putBackReceiptAction = serverAction("submission_receipt_put_back", (rfp_id: string, receipt_id?: string) => ({ rfp_id, ...(receipt_id ? { receipt_id } : {}) }));

/** BR-010, rule 12: the final outcome beside the CRM's disposition. A match closes the RFP. */
export const submitOutcome = serverAction("outcome_record", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  deal_status: text(formData, "deal_status") || null,
  final_outcome: text(formData, "final_outcome"),
  outcome_reason: text(formData, "outcome_reason"),
  client_feedback: text(formData, "client_feedback"),
}));

/** Rule 12 "outcome mismatch resolution": a person picks the final outcome over two disagreeing sources. */
export const submitMismatchResolution = serverAction("outcome_resolve_mismatch", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  final_outcome: text(formData, "final_outcome"),
  rationale: text(formData, "rationale"),
}));

/** D-030: a person says where the response meets a mandatory instruction. */
export const confirmInstructionAction = serverAction("instruction_confirm", (rfp_id: string, requirement_id: string, how: string) => ({ rfp_id, requirement_id, how }));

/** S-01. A person says the solicitation asks for no separate artifacts, and what they checked. */
export const submitNoArtifacts = serverAction("submission_no_artifacts", (rfp_id: string, formData: FormData) => ({ rfp_id, note: text(formData, "note") }));

/**
 * D-417. A person marks a checklist reminder (the client's logo, the signed letter) done, or not done.
 * A person's word on what they did outside Signet, so Ask has no way to it.
 */
export async function markReminderAction(rfp_id: string, reminder: string, done: boolean): Promise<SubmissionActionResult> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  if (hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: "That RFP cannot be found." };
  const r = markReminder(db, { rfp_id, reminder, done: done === true, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}/submission`);
  return r;
}
