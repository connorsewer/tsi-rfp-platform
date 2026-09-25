"use server";

import { acting, writer } from "@/lib/shell/me";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { confirmField } from "@/lib/extract/confirm";
import { startStep } from "@/lib/chain/steps";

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
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startStep(getDb(), gateway, rfp_id, "extraction");
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: r.ok, message: r.ok ? "Extraction started. It takes about five minutes; the decision package follows on its own." : r.message };
}

export async function confirmExtractedField(rfp_id: string, formData: FormData): Promise<ExtractActionResult> {
  const extracted_field_id = String(formData.get("extracted_field_id") ?? "");
  const human_value = String(formData.get("human_value") ?? "");
  const confirmed_by = await acting();
  if (!human_value.trim()) return { ok: false, message: "Enter the value you are confirming." };

  const result = confirmField(getDb(), { extracted_field_id, human_value, confirmed_by });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  if (!result.ok) return { ok: false, message: result.error ?? "Could not confirm that field." };
  return {
    ok: true,
    message: result.applied_column ? `Confirmed. ${result.field_name} was written to the RFP.` : "Confirmed.",
  };
}
