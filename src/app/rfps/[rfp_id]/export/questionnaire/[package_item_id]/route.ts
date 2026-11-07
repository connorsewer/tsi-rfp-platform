import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/domain/db";
import { fileResponse, XLSX_TYPE } from "@/lib/export/download";
import { exportDir } from "@/lib/export/paths";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * S-02. The buyer's questionnaire with every approved answer filled in, as a download. Filling is
 * part of the download: the same answers again serve the file already written (S-04), so nobody
 * needs a server folder to get the file. The filled workbook carries every approved answer, so it
 * follows the Word copies' rule (`takes-word.ts`): a writer or a super admin takes it.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/questionnaire/[package_item_id]">) {
  const gate = await writer();
  if (!gate.ok) return refused(gate);
  const { rfp_id, package_item_id } = await ctx.params;
  try {
    const result = await fillQuestionnaire(getDb(), rfp_id, package_item_id, gate.me.actorId, { reuse: true });
    const file = path.resolve(result.path);
    if (!file.startsWith(exportDir(rfp_id) + path.sep)) return new Response("That file is not one of this RFP's exports.", { status: 404 });
    return fileResponse(fs.readFileSync(file), path.basename(file), XLSX_TYPE);
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    return new Response(missing ? "The buyer's workbook is not stored on this site any more, so it cannot be filled. Add it again on Triage › Files and checks." : (err as Error).message, {
      status: 404,
      // D-431: a press that still lands here (the file went after the page loaded) saves a note named for what it says.
      headers: { "Content-Type": "text/plain; charset=utf-8", ...(missing ? { "Content-Disposition": `attachment; filename="${NOT_STORED}"` } : {}) },
    });
  }
}

export const NOT_STORED = "Workbook not stored.txt";

const WORKBOOK_IS_WRITERS = "The filled workbook is for the people who write the answers. You can read every answer on the Draft page.";

/** Signed out asks for a sign-in; anyone else reads why, as the Word routes do. */
function refused(gate: { code: string; message: string }): Response {
  const signedOut = gate.code === "signed_out";
  return new Response(signedOut ? gate.message : WORKBOOK_IS_WRITERS, { status: signedOut ? 401 : 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
