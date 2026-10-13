import { getDb } from "@/lib/domain/db";
import { sourcePages } from "@/lib/extract/source-pages";
import { hiddenRfp } from "@/lib/shell/missing";
import { reader } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** Parsing step 3 (D-196): a file's passages and the rows they became, for the page beside Requirements' list. */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/requirements/passages/[package_item_id]">) {
  const gate = await reader();
  if (!gate.ok) return Response.json({ error: gate.message }, { status: 401 });
  const { rfp_id, package_item_id } = await ctx.params;
  const db = getDb();
  const pages = hiddenRfp(db, rfp_id, gate.me.actorId) ? null : sourcePages(db, rfp_id, package_item_id);
  if (!pages) return Response.json({ error: "That file has no passages on this RFP." }, { status: 404 });
  return Response.json(pages, { headers: { "Cache-Control": "private, no-store" } });
}
