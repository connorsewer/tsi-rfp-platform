"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import { decideGate, type GateFinalDisposition } from "@/lib/extract/gates";

export interface GateActionResult {
  ok: boolean;
  message: string;
}

/** The only UI path to a final disposition. A person and a rationale, every time. */
export async function recordGateDisposition(rfp_id: string, formData: FormData): Promise<GateActionResult> {
  const gate_id = String(formData.get("gate_id") ?? "");
  const disposition = String(formData.get("final_disposition") ?? "");
  const decided_by = String(formData.get("decided_by") ?? "");
  const notes = String(formData.get("notes") ?? "");

  if (!GATE_FINAL_DISPOSITION.includes(disposition as GateFinalDisposition)) return { ok: false, message: "Pick a disposition." };
  // package.md: the rationale is required (rule 12 acts carry a reason). decideGate itself still accepts none.
  if (!notes.trim()) return { ok: false, message: "Say what settled it. The rationale stays on the record with your name." };

  const result = decideGate(getDb(), { gate_id, final_disposition: disposition as GateFinalDisposition, decided_by, notes });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  if (!result.ok) return { ok: false, message: result.error ?? "Could not record that disposition." };
  return { ok: true, message: "Disposition recorded." };
}
