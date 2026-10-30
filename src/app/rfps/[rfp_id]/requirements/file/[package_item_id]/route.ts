import { getDb } from "@/lib/domain/db";
import { storedPdf } from "@/lib/extract/source-pages";
import { hiddenRfp } from "@/lib/shell/missing";
import { reader } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * Parsing step 3 (D-196): an RFP file's PDF, for Requirements to draw its pages beside the list. Anyone
 * who reads the RFP reads its files; a practice RFP's are its owner's alone and read as missing to anyone else.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/requirements/file/[package_item_id]">) {
  const gate = await reader();
  if (!gate.ok) return text(gate.message, 401);
  const { rfp_id, package_item_id } = await ctx.params;
  const db = getDb();
  const pdf = hiddenRfp(db, rfp_id, gate.me.actorId) ? null : storedPdf(db, rfp_id, package_item_id);
  if (!pdf) return text("That file is not one of this RFP's PDFs.", 404);
  const ascii = pdf.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(pdf.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.bytes.length),
      "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(pdf.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
