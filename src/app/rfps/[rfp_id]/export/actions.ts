"use server";

import path from "node:path";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { exportApprovedDocx } from "@/lib/export/docx";
import { shortPath } from "@/lib/export/paths";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { zohoCsv } from "@/lib/export/zoho";
import { decideChange, importEditedDocument } from "@/lib/export/upload";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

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

export interface UploadActionResult {
  ok: boolean;
  message: string;
  /** Where the proposed changes are reviewed, when the file had any. */
  href?: string;
}

const summaryLine = (r: { changed: number; unchanged: number; unknown: number }) =>
  [
    r.changed ? `${r.changed} ${r.changed === 1 ? "answer changed" : "answers changed"}` : "No answer changed",
    r.unchanged ? `${r.unchanged} unchanged` : null,
    r.unknown ? `${r.unknown} not from this RFP, skipped` : null,
  ]
    .filter(Boolean)
    .join(", ");

/** An edited working copy back from Word. Proposes changes only; each one waits for a person. */
export async function uploadEditedCopy(rfp_id: string, formData: FormData): Promise<UploadActionResult> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the edited .docx." };
  const result = await importEditedDocument(getDb(), { rfp_id, file_name: file.name, buffer: Buffer.from(await file.arrayBuffer()), actor_id: DEMO_ACTOR_ID });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: `${summaryLine(result)}.`, href: result.changed ? `/rfps/${rfp_id}/export/changes/${result.document_import_id}` : undefined };
}

/** Accept or reject one change from an uploaded document. Accepting writes the next version. */
export async function decideDocumentChange(rfp_id: string, input: { change_id: string; decision: "accepted" | "rejected" }): Promise<ExportActionResult> {
  const result = decideChange(getDb(), { change_id: input.change_id, decision: input.decision, actor_id: DEMO_ACTOR_ID });
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: result.ok, message: result.message };
}
