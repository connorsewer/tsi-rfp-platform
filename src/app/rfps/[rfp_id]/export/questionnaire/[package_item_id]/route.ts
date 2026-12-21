import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { fileResponse, XLSX_TYPE } from "@/lib/export/download";
import { exportDir } from "@/lib/export/paths";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { CellWriteError } from "@/lib/export/xlsx-cells";
import { ZipTooLargeError } from "@/lib/ingest/zip-guard";
import { REFUSAL_COOKIE, sourceStored, type ExportNotice } from "@/lib/export/source-stored";
import { package_items } from "@/lib/domain/schema";
import { errorText, log } from "@/lib/log/logger";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * S-02. The buyer's questionnaire with every answer filled in (D-565: approved or not), as a download.
 * Filling is part of the download: the same answers again serve the file already written (S-04), so nobody
 * needs a server folder to get the file. The filled workbook carries the answers, so it
 * follows the Word copies' rule (`takes-word.ts`): a writer or a super admin takes it.
 * D-505: `?copy=working` is the Excel working copy instead: every latest answer, approved or not,
 * named as not for the buyer, to edit in Excel and bring back.
 */
export async function GET(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/questionnaire/[package_item_id]">) {
  const gate = await writer();
  if (!gate.ok) return refused(gate);
  const { rfp_id, package_item_id } = await ctx.params;
  const db = getDb();
  // D-431: a filled copy kept from before could still be served after the buyer's file went, so the source is checked first.
  const item = db.select({ rfp_id: package_items.rfp_id, ref: package_items.storage_reference }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item || item.rfp_id !== rfp_id) return back(rfp_id, "workbook_not_filled");
  if (!sourceStored(item.ref)) {
    log.warn("export", "questionnaire source missing", { rfp_id, package_item_id });
    return back(rfp_id, "workbook_missing");
  }
  try {
    const mode = new URL(request.url).searchParams.get("copy") === "working" ? "working" : "final";
    const result = await fillQuestionnaire(db, rfp_id, package_item_id, gate.me.actorId, { reuse: true, mode });
    const file = path.resolve(result.path);
    if (!file.startsWith(exportDir(rfp_id) + path.sep)) return back(rfp_id, "workbook_not_filled");
    return fileResponse(fs.readFileSync(file), path.basename(file), XLSX_TYPE);
  } catch (err) {
    log.error("export", "questionnaire fill failed", { rfp_id, package_item_id, error: errorText(err) });
    // D-431: a press never saves a note as a file. It comes back to Export, which says what happened.
    // D-451's refusals already say what to do, so Export shows their words.
    if (err instanceof CellWriteError || err instanceof ZipTooLargeError) return back(rfp_id, "workbook_refused", err.message);
    return back(rfp_id, (err as NodeJS.ErrnoException).code === "ENOENT" ? "workbook_missing" : "workbook_not_filled");
  }
}

/** D-431: back to Export with a notice the page shows once; a refusal's own words ride in a one-minute cookie. */
function back(rfp_id: string, notice: ExportNotice, words?: string): Response {
  const headers = new Headers({ Location: `/rfps/${rfp_id}/export?notice=${notice}#s-docx`, "Cache-Control": "no-store" });
  if (words) headers.append("Set-Cookie", `${REFUSAL_COOKIE}=${encodeURIComponent(words)}; Path=/rfps/${rfp_id}/export; Max-Age=60; HttpOnly; SameSite=Lax`);
  return new Response(null, { status: 303, headers });
}

const WORKBOOK_IS_WRITERS = "The filled workbook is for the people who write the answers. You can read every answer on the Draft page.";

/** Signed out asks for a sign-in; anyone else reads why, as the Word routes do. */
function refused(gate: { code: string; message: string }): Response {
  const signedOut = gate.code === "signed_out";
  return new Response(signedOut ? gate.message : WORKBOOK_IS_WRITERS, { status: signedOut ? 401 : 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
