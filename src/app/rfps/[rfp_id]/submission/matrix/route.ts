import { getDb } from "@/lib/domain/db";
import { complianceWorkbook } from "@/lib/export/compliance-matrix";

export const dynamic = "force-dynamic";

/** D-030: the compliance matrix as a workbook, built from the current state each time. */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/submission/matrix">) {
  const { rfp_id } = await ctx.params;
  const { buffer, name } = await complianceWorkbook(getDb(), rfp_id);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
