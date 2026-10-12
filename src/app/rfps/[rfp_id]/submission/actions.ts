"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * Submit's acts, defined once in `lib/export/submission-actions.ts` (WO-ask step 2, slice C). Final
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

/** Final QA, start: allowed once every question is approved. Moves the RFP to final_qa and starts the two reads (D-119, D-121). */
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
