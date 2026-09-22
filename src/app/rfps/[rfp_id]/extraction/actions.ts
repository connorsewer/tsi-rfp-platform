"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { confirmField } from "@/lib/extract/confirm";
import { extractionRefusal, latestExtractionJob, runExtraction } from "@/lib/extract/run";
import { isJobLive, runDetached, startJob } from "@/lib/extract/jobs";

export interface ExtractActionResult {
  ok: boolean;
  message: string;
}

/**
 * Starts metadata -> requirements -> gates and returns at once. The run takes
 * minutes, so it goes on without the request; the `jobs` row carries progress
 * and the page re-reads it every few seconds.
 */
export async function startExtraction(rfp_id: string): Promise<ExtractActionResult> {
  const db = getDb();
  const refusal = extractionRefusal(db, rfp_id);
  if (refusal) return { ok: false, message: refusal };
  if (isJobLive(latestExtractionJob(db, rfp_id))) return { ok: false, message: "Extraction is already running. Its progress is on this page." };

  const correlation_id = `extract-${rfp_id}-${Date.now()}`;
  const job = startJob(db, { kind: "extraction", rfp_id, correlation_id, progress_message: "Reading the package" });
  runDetached(db, job.job_id, () => runExtraction(db, gateway, rfp_id, correlation_id, { job_id: job.job_id }));
  return { ok: true, message: "Extraction started. It takes about five minutes, and this page updates as it goes." };
}

export async function confirmExtractedField(rfp_id: string, formData: FormData): Promise<ExtractActionResult> {
  const extracted_field_id = String(formData.get("extracted_field_id") ?? "");
  const human_value = String(formData.get("human_value") ?? "");
  const confirmed_by = String(formData.get("confirmed_by") ?? "");
  if (!human_value.trim()) return { ok: false, message: "Enter the value you are confirming." };

  const result = confirmField(getDb(), { extracted_field_id, human_value, confirmed_by });
  revalidatePath(`/rfps/${rfp_id}/extraction`);
  if (!result.ok) return { ok: false, message: result.error ?? "Could not confirm that field." };
  return {
    ok: true,
    message: result.applied_column ? `Confirmed. ${result.field_name} was written to the RFP.` : "Confirmed.",
  };
}
