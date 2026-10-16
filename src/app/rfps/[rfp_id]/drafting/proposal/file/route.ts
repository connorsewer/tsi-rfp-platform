import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { docxResponse } from "@/lib/export/download";
import { buildProposal, proposalClosed, proposalTakeable, recordProposalDownload } from "@/lib/export/proposal/build";
import { wordRefused } from "@/lib/export/takes-word";
import { writer } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * D-177. The branded proposal as it stands: Nikki's template, filled from the RFP and Draft › Proposal. A writer's or a super admin's (`takes-word.ts`).
 * D-225: a super admin takes it at any stage; before it opens, the file is marked as a draft.
 */
export async function GET(_request: Request, ctx: RouteContext<"/rfps/[rfp_id]/drafting/proposal/file">) {
  const gate = await writer();
  if (!gate.ok) return wordRefused(gate);
  const { rfp_id } = await ctx.params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return new Response("No such RFP.", { status: 404 });
  if (!proposalTakeable(rfp.lifecycle_state, gate.me.role)) return new Response(proposalClosed(rfp.lifecycle_state), { status: 409 });
  try {
    const built = await buildProposal(db, rfp_id);
    recordProposalDownload(db, rfp_id, gate.me.actorId, built);
    return docxResponse(built.buffer, built.file_name);
  } catch (err) {
    return new Response((err as Error).message, { status: 500 });
  }
}
