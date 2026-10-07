"use server";

import { acting } from "@/lib/shell/me";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { confirmField } from "@/lib/extract/confirm";

export interface ExtractActionResult {
  ok: boolean;
  message: string;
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
