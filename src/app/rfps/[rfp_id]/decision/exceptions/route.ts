import { getDb } from "@/lib/domain/db";
import { exceptionsWorkbook } from "@/lib/write/contract-exceptions";

export const dynamic = "force-dynamic";

/** D-121: the contract exceptions table, prepared from past positions for legal to decide. */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/decision/exceptions">) {
  const { rfp_id } = await ctx.params;
  const { buffer, name } = await exceptionsWorkbook(getDb(), rfp_id);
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
