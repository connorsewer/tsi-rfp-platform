import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/lib/domain/db";
import { fileResponse } from "@/lib/export/download";
import { zohoCsv } from "@/lib/export/zoho";
import { actorId } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** The Zoho preview as a CSV download. Nothing is written to Zoho; the same rows again serve the same file (S-04). */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/zoho">) {
  const { rfp_id } = await ctx.params;
  try {
    const file = zohoCsv(getDb(), rfp_id, (await actorId()), { reuse: true });
    return fileResponse(fs.readFileSync(file), path.basename(file), "text/csv; charset=utf-8");
  } catch (err) {
    return new Response((err as Error).message, { status: 404 });
  }
}
