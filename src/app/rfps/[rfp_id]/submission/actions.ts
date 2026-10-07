"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { authorizeSubmission, confirmNoArtifacts, recordOutcome, recordReceipt, resolveOutcomeMismatch, type Result } from "@/lib/export/submission";
import { signOffFinalQa, startFinalQa, type FinalQaResult } from "@/lib/export/final-qa";
import { confirmInstruction } from "@/lib/export/compliance-matrix";
import { acting } from "@/lib/shell/me";
import { gateway } from "@/lib/ai-gateway/index";
import { readLossOnRecord } from "@/lib/outcomes/loss-judge";
import { startResponseRead } from "@/lib/export/response-read";
import { startPlacements } from "@/lib/export/compliance-suggest";

export interface SubmissionActionResult {
  ok: boolean;
  message: string;
}

function finish<T>(rfp_id: string, result: Result<T>, message: (value: T) => string): SubmissionActionResult {
  if (!result.ok) return { ok: false, message: result.error };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  revalidatePath("/today");
  return { ok: true, message: message(result.value) };
}

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();
const lines = (value: FormDataEntryValue | null) =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
const oneOf = <T extends readonly string[]>(list: T, value: string): value is T[number] => (list as readonly string[]).includes(value);

const fromQa = (r: FinalQaResult): Result<FinalQaResult & { ok: true }> => (r.ok ? { ok: true, value: r } : r);

/** Final QA, start: allowed once every question is approved. Moves the RFP to final_qa. */
export async function submitStartFinalQa(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const db = getDb();
  const started_by = await acting();
  const r = fromQa(startFinalQa(db, { rfp_id, started_by, note: text(formData, "note") }));
  // D-119: the whole response is read once as QA starts; the result shows on this step.
  if (r.ok) startResponseRead(db, gateway, rfp_id, started_by);
  // D-121: and the open instructions on the compliance matrix get suggested places.
  if (r.ok) startPlacements(db, gateway, rfp_id, started_by);
  return finish(rfp_id, r, () => "Final QA started. The whole response is being read for conflicts.");
}

/** D-119: read the whole response again, after edits or when the last read didn't finish. */
export async function readResponseAgain(rfp_id: string): Promise<SubmissionActionResult> {
  startResponseRead(getDb(), gateway, rfp_id, await acting());
  revalidatePath(`/rfps/${rfp_id}/submission`);
  return { ok: true, message: "Reading the whole response." };
}

/** D-121: suggest where each open instruction on the compliance matrix is met. */
export async function suggestPlacementsAction(rfp_id: string): Promise<SubmissionActionResult> {
  const r = startPlacements(getDb(), gateway, rfp_id, await acting());
  revalidatePath(`/rfps/${rfp_id}/submission`);
  return r;
}

/** Final QA, sign-off with a note. The RFP stays at final_qa until the submission is authorized. */
export async function submitSignOffFinalQa(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const note = text(formData, "note");
  if (!note) return { ok: false, message: "Say what final QA checked." };
  return finish(rfp_id, fromQa(signOffFinalQa(getDb(), { rfp_id, signed_off_by: (await acting()), note })), () => "Final QA signed off. Authorizing the submission is next.");
}

/** submit.md "Authorize the submission". Records who said go, for this exact package. Nothing is sent. */
export async function submitAuthorization(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const submission_method = text(formData, "submission_method");
  if (!oneOf(E.SUBMISSION_METHOD, submission_method)) return { ok: false, message: "Pick how this is being submitted." };
  const rationale = text(formData, "rationale");
  if (!rationale) return { ok: false, message: "Say why this package is ready to go." };

  return finish(
    rfp_id,
    authorizeSubmission(getDb(), {
      rfp_id,
      authorized_by: (await acting()),
      submission_method,
      conditions: lines(formData.get("conditions")),
      package_version: text(formData, "package_version") || "v1",
      rationale,
    }),
    (row) => `Submission authorized for package ${row.package_version}, checksum ${row.package_checksum.slice(0, 12)}. Nothing was sent.`,
  );
}

export async function submitReceipt(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const submission_method = text(formData, "submission_method");
  const confirmation_type = text(formData, "confirmation_type");
  if (!oneOf(E.SUBMISSION_METHOD, submission_method)) return { ok: false, message: "Pick how it was submitted." };
  if (!oneOf(E.CONFIRMATION_TYPE, confirmation_type)) return { ok: false, message: "Pick what kind of confirmation you have." };

  return finish(
    rfp_id,
    recordReceipt(getDb(), {
      rfp_id,
      submitted_by: (await acting()),
      submission_method,
      confirmation_type,
      confirmation_identifier: text(formData, "confirmation_identifier"),
      evidence_references: lines(formData.get("evidence_references")),
    }),
    (row) => (row.confirmation_identifier ? `Receipt recorded: ${row.confirmation_identifier}.` : "Receipt recorded. Delivery reads unknown until there's a confirmation number."),
  );
}

export async function submitOutcome(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const final_outcome = text(formData, "final_outcome");
  if (!oneOf(E.FINAL_OUTCOME, final_outcome)) return { ok: false, message: "Pick the final outcome." };
  const db = getDb();
  const result = finish(
    rfp_id,
    recordOutcome(db, {
      rfp_id,
      deal_status: text(formData, "deal_status") || null,
      final_outcome,
      outcome_reason: text(formData, "outcome_reason"),
      confirmed_by: (await acting()),
      client_feedback: text(formData, "client_feedback"),
    }),
    (row) =>
      row.reconciliation_status === "mismatch"
        ? "Recorded as a mismatch: the CRM and this record disagree. Resolve it below."
        : row.reconciliation_status === "pending_confirmation"
          ? `Outcome recorded: ${(row.final_outcome ?? "unknown").replace(/_/g, " ")}. The RFP closes once the CRM's disposition is recorded and matches.`
          : `Outcome recorded: ${(row.final_outcome ?? "unknown").replace(/_/g, " ")}.`,
  );
  if (result.ok) void readLossOnRecord(db, gateway, rfp_id);
  return result;
}

/** Rule 12 "outcome mismatch resolution": a person picks the final outcome over two disagreeing sources. */
export async function submitMismatchResolution(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const final_outcome = text(formData, "final_outcome");
  if (!oneOf(E.FINAL_OUTCOME, final_outcome)) return { ok: false, message: "Pick the final outcome." };
  const db = getDb();
  const result = finish(
    rfp_id,
    resolveOutcomeMismatch(db, { rfp_id, final_outcome, reason: text(formData, "rationale"), resolved_by: (await acting()) }),
    (row) => `Mismatch resolved: ${(row.final_outcome ?? "unknown").replace(/_/g, " ")}. Both sources stay on the record.`,
  );
  if (result.ok) void readLossOnRecord(db, gateway, rfp_id);
  return result;
}

/** D-030: a person says where the response meets a mandatory instruction. */
export async function confirmInstructionAction(rfp_id: string, requirement_id: string, how: string): Promise<SubmissionActionResult> {
  const r = confirmInstruction(getDb(), { rfp_id, requirement_id, how, actor_id: (await acting()) });
  if (r.ok) {
    revalidatePath(`/rfps/${rfp_id}`, "layout");
    revalidatePath("/today");
  }
  return r;
}

/** S-01. A person says the solicitation asks for no separate artifacts, and what they checked. */
export async function submitNoArtifacts(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  return finish(rfp_id, confirmNoArtifacts(getDb(), { rfp_id, actor_id: (await acting()), note: text(formData, "note") }), () => "Recorded: no forms or exhibits are required.");
}
