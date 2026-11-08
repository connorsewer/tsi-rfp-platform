import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { fileResponse } from "@/lib/export/download";
import { packageZip } from "@/lib/export/package-zip";
import { wordRefused } from "@/lib/export/takes-word";
import { writer } from "@/lib/shell/me";
import { teamDay } from "@/lib/time/days";

export const dynamic = "force-dynamic";

/** D-238 (SD-PR3). Download .zip on Export. A writer or a super admin takes it, as the Word copies (`takes-word.ts`). */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/export/package">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const { rfp_id } = await ctx.params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return new Response("No such RFP.", { status: 404 });
  const buffer = await packageZip(db, rfp_id, gate.me.actorId);
  const name = `${(rfp.solicitation_number ? `RFP ${rfp.solicitation_number}` : rfp.rfp_name).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80)} - package - ${teamDay()}.zip`;
  return fileResponse(buffer, name, "application/zip");
}
