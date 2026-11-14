"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { importEditedDocument } from "@/lib/export/upload";
import { excelCopyOutcome, rfpCopyOutcome } from "@/lib/export/upload-lines";
import { importExcelCopy } from "@/lib/export/excel-back";
import { acting } from "@/lib/shell/me";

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

/** An edited working copy back from Word. Proposes changes only; each one waits for a person. */
export async function uploadEditedCopy(rfp_id: string, formData: FormData): Promise<UploadActionResult> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the edited .docx." };
  const db = getDb();
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await importEditedDocument(db, { rfp_id, file_name: file.name, buffer, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  // D-204: comments came back onto their threads in the upload itself. What it says is Ask's card's too (D-218).
  const outcome = await rfpCopyOutcome(db, rfp_id, buffer, result);
  return { ok: true, ...outcome };
}


/** D-505. An Excel working copy back. Proposes changes only, as the Word copy does; each one waits for a person. */
export async function bringBackFromExcel(rfp_id: string, package_item_id: string, formData: FormData): Promise<UploadActionResult> {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose the Excel working copy (.xlsx)." };
  const db = getDb();
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await importExcelCopy(db, { rfp_id, package_item_id, file_name: file.name, buffer, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, ...excelCopyOutcome(rfp_id, result) };
}
