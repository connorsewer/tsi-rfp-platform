"use server";

import { serverAction } from "@/lib/actions/server";

/** Fields' one act, defined in `lib/extract/field-actions.ts`: a person's word on a value. */
export interface ExtractActionResult {
  ok: boolean;
  message: string;
}

export const confirmExtractedField = serverAction("extracted_field_confirm", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  extracted_field_id: String(formData.get("extracted_field_id") ?? ""),
  human_value: String(formData.get("human_value") ?? ""),
}));

/** D-382. A person's word that the RFP does not state a field. */
export const markFieldNotStated = serverAction("extracted_field_not_stated", (rfp_id: string, extracted_field_id: string, undo?: boolean) => ({ rfp_id, extracted_field_id, ...(undo ? { undo: true } : {}) }));

/** D-265. Whether the proposal has an executive summary, and its page limit (0: none): Draft › Proposal's save, the summary alone. */
export const saveSummaryChoice = serverAction("proposal_save_choices", (rfp_id: string, on: boolean, pages: number) => ({
  rfp_id,
  template: null,
  cover: null,
  lockup: null,
  answers: null,
  fields: null,
  summary_on: on,
  summary_pages: pages,
}));
