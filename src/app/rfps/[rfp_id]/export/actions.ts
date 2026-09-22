"use server";

import path from "node:path";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { exportApprovedDocx } from "@/lib/export/docx";
import { shortPath } from "@/lib/export/paths";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { zohoCsv } from "@/lib/export/zoho";

export interface ExportActionResult {
  ok: boolean;
  message: string;
}

/** Wraps a write so a guard's message reaches the page instead of a stack trace. */
async function attempt(rfp_id: string, run: () => Promise<string>): Promise<ExportActionResult> {
  try {
    const message = await run();
    revalidatePath(`/rfps/${rfp_id}/export`);
    revalidatePath(`/rfps/${rfp_id}/submission`);
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

export async function runDocxExport(rfp_id: string): Promise<ExportActionResult> {
  return attempt(rfp_id, async () => `Wrote ${path.basename(await exportApprovedDocx(getDb(), rfp_id))}.`);
}

export async function runQuestionnaireFill(rfp_id: string, formData: FormData): Promise<ExportActionResult> {
  const package_item_id = String(formData.get("package_item_id") ?? "");
  if (!package_item_id) return { ok: false, message: "Pick the questionnaire to fill." };
  return attempt(rfp_id, async () => {
    const result = await fillQuestionnaire(getDb(), rfp_id, package_item_id);
    const unslotted = result.unslotted.length === 0 ? "Every approved answer had a slot." : `${result.unslotted.length} approved answer(s) had no slot.`;
    return `${result.written.length} cell(s) written to ${path.basename(result.path)}. ${unslotted}`;
  });
}

export async function runZohoCsv(rfp_id: string): Promise<ExportActionResult> {
  return attempt(rfp_id, async () => `Wrote ${shortPath(zohoCsv(getDb(), rfp_id))}. Nothing was written to Zoho.`);
}
