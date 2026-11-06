import { getDb } from "@/lib/domain/db";
import { fileResponse, XLSX_TYPE } from "@/lib/export/download";
import { wordRefused } from "@/lib/export/takes-word";
import { buildGatesExport, exportError, parseChoice, recordGatesExport, RFP_NOT_FOUND } from "@/lib/extract/gates-export";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * D-395: an RFP's gates as Excel or Word, to send to experts by email. `group`, `gates` ("open", the default, or
 * "every") and `file` choose which; `format` is "xlsx" or "docx". Only a writer or a super admin takes one, and each
 * download is recorded with who, what and when.
 */
export async function GET(request: Request, ctx: RouteContext<"/rfps/[rfp_id]/requirements/gates-export">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const { rfp_id } = await ctx.params;
  const params = new URL(request.url).searchParams;
  const choice = parseChoice(params);
  const format = params.get("format");
  if (!choice || (format !== "xlsx" && format !== "docx")) return new Response("Choose a group and Excel or Word.", { status: 400 });
  const db = getDb();
  try {
    const built = await buildGatesExport(db, rfp_id, choice, format, gate.me.name, gate.me.actorId);
    if (built.count === 0) return new Response("No gates match that choice.", { status: 404 });
    recordGatesExport(db, rfp_id, gate.me.actorId, choice, format, built.ids);
    return fileResponse(built.buffer!, built.name, format === "xlsx" ? XLSX_TYPE : DOCX);
  } catch (err) {
    const message = exportError(err);
    return new Response(message, { status: message === RFP_NOT_FOUND ? 404 : 500 });
  }
}
