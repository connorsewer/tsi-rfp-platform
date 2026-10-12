"use server";

import { serverAction } from "@/lib/actions/server";

/** Fields' one act, defined in `lib/extract/field-actions.ts` (WO-ask step 2, slice C): a person's word on a value. */
export interface ExtractActionResult {
  ok: boolean;
  message: string;
}

export const confirmExtractedField = serverAction("extracted_field_confirm", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  extracted_field_id: String(formData.get("extracted_field_id") ?? ""),
  human_value: String(formData.get("human_value") ?? ""),
}));
