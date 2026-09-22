"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { authorizeSubmission, recordOutcome, recordReceipt, type Result } from "@/lib/export/submission";

export interface SubmissionActionResult {
  ok: boolean;
  message: string;
}

function finish<T>(rfp_id: string, result: Result<T>, message: (value: T) => string): SubmissionActionResult {
  if (!result.ok) return { ok: false, message: result.error };
  revalidatePath(`/rfps/${rfp_id}/submission`);
  revalidatePath(`/rfps/${rfp_id}`);
  return { ok: true, message: message(result.value) };
}

const lines = (value: FormDataEntryValue | null) =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export async function submitAuthorization(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const submission_method = String(formData.get("submission_method") ?? "") as (typeof E.SUBMISSION_METHOD)[number];
  if (!E.SUBMISSION_METHOD.includes(submission_method)) return { ok: false, message: "Pick how this is being submitted." };

  return finish(
    rfp_id,
    authorizeSubmission(getDb(), {
      rfp_id,
      authorized_by: String(formData.get("authorized_by") ?? ""),
      submission_method,
      conditions: lines(formData.get("conditions")),
      package_version: String(formData.get("package_version") ?? "").trim() || "v1",
    }),
    (row) => `Authorized by ${row.authorized_by}. Package checksum ${row.package_checksum.slice(0, 12)}…. The app still does not submit.`,
  );
}

export async function submitReceipt(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const submission_method = String(formData.get("submission_method") ?? "") as (typeof E.SUBMISSION_METHOD)[number];
  const confirmation_type = String(formData.get("confirmation_type") ?? "") as (typeof E.CONFIRMATION_TYPE)[number];
  if (!E.SUBMISSION_METHOD.includes(submission_method)) return { ok: false, message: "Pick how it was submitted." };
  if (!E.CONFIRMATION_TYPE.includes(confirmation_type)) return { ok: false, message: "Pick what kind of confirmation you have." };

  return finish(
    rfp_id,
    recordReceipt(getDb(), {
      rfp_id,
      submitted_by: String(formData.get("submitted_by") ?? ""),
      submission_method,
      confirmation_type,
      confirmation_identifier: String(formData.get("confirmation_identifier") ?? ""),
      evidence_references: lines(formData.get("evidence_references")),
    }),
    (row) => `Receipt recorded by ${row.submitted_by}. Delivery reads ${row.delivery_status.replace(/_/g, " ")}.`,
  );
}

export async function submitOutcome(rfp_id: string, formData: FormData): Promise<SubmissionActionResult> {
  const final_outcome = String(formData.get("final_outcome") ?? "");
  return finish(
    rfp_id,
    recordOutcome(getDb(), {
      rfp_id,
      deal_status: String(formData.get("deal_status") ?? "").trim() || null,
      rfp_disposition: String(formData.get("rfp_disposition") ?? "").trim() || null,
      final_outcome: E.FINAL_OUTCOME.includes(final_outcome as (typeof E.FINAL_OUTCOME)[number]) ? (final_outcome as (typeof E.FINAL_OUTCOME)[number]) : undefined,
      outcome_reason: String(formData.get("outcome_reason") ?? ""),
      confirmed_by: String(formData.get("confirmed_by") ?? ""),
      client_feedback: String(formData.get("client_feedback") ?? ""),
    }),
    (row) =>
      row.reconciliation_status === "mismatch"
        ? "The deal and the disposition disagree, so this is recorded as a mismatch. A person resolves it."
        : `Outcome recorded as ${row.reconciliation_status}${row.final_outcome ? `, ${row.final_outcome.replace(/_/g, " ")}` : ""}.`,
  );
}
