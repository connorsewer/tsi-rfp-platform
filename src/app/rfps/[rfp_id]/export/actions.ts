"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { importEditedDocument } from "@/lib/export/upload";
import { appWords, readWordExtras } from "@/lib/export/word-extras";
import { count } from "@/lib/format/count";
import { fromWordLine } from "@/lib/comments/word";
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
  const db = getDb();
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await importEditedDocument(db, { rfp_id, file_name: file.name, buffer, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.message };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  // Writer view W3: words typed outside the boxes are read on the review page. D-204: comments
  // came back onto their threads in the upload itself.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const extras = rfp ? await readWordExtras(buffer, appWords(db, rfp)).catch(() => null) : null;
  const loose = extras?.loose.length ? `${count(extras.loose.length, "paragraph")} outside the answer boxes to read` : null;
  const comments = fromWordLine(result.comments);
  return {
    ok: true,
    message: [summaryLine(result), loose, comments ? `${comments}; they're on the Document` : null].filter(Boolean).join(". ") + ".",
    href: result.changed || loose ? `/rfps/${rfp_id}/export/changes/${result.document_import_id}` : comments ? `/rfps/${rfp_id}/drafting/document` : undefined,
  };
}

