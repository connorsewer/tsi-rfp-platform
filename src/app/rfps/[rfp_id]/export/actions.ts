"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { decideChange, importEditedDocument } from "@/lib/export/upload";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export interface ExportActionResult {
  ok: boolean;
  message: string;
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
