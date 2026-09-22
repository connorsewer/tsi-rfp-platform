"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { confirmField } from "@/lib/extract/confirm";
import { runExtraction } from "@/lib/extract/run";

export interface ExtractActionResult {
  ok: boolean;
  message: string;
}

/**
 * Runs metadata -> requirements -> gates. The `jobs` row carries progress, so a
 * refresh of the page shows where it got to even while this is still running.
 */
export async function startExtraction(rfp_id: string): Promise<ExtractActionResult> {
  const db = getDb();
  const result = await runExtraction(db, gateway, rfp_id, `extract-${rfp_id}-${Date.now()}`);
  revalidatePath(`/rfps/${rfp_id}/extraction`);
  revalidatePath(`/rfps/${rfp_id}/requirements`);
  if (!result.ok) return { ok: false, message: result.reason ?? "Extraction did not run." };
  return {
    ok: true,
    message: `${result.metadata?.fields_written ?? 0} fields, ${result.requirements?.requirements_written ?? 0} requirements, ${result.gates?.gates_written ?? 0} gates. $${result.cost_usd.toFixed(4)}.`,
  };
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
