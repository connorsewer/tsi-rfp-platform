import { notFound } from "next/navigation";
import { RfpHeader } from "@/components/rfp/rfp-header";
import { StageBar } from "@/components/rfp/stage-bar";
import { costForRfp } from "@/lib/ai-gateway/cost";
import { getDb } from "@/lib/domain/db";
import { rfpFrame } from "@/lib/rfp/frame";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { lastBid } from "@/lib/write/last-time";

export const dynamic = "force-dynamic";

/**
 * WO-UI-04. One header block and the stage bar; nothing else repeats the stage name.
 * Full bleed so Write can run three panes edge to edge; other tabs get the usual padding
 * unless their root carries `data-page-bleed`.
 */
export default async function RfpWorkspaceLayout({ children, params }: LayoutProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrame(db, rfp_id);
  if (!frame) notFound();
  const { total_usd } = await costForRfp(rfp_id, db);

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 bg-surface">
        <RfpHeader frame={frame} costUsd={total_usd} actorId={DEMO_ACTOR_ID} lastBid={lastBid(db, rfp_id)} />
        <StageBar rfpId={rfp_id} facts={frame.facts} counts={frame.counts} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-10 has-[[data-page-bleed]]:overflow-hidden has-[[data-page-bleed]]:p-0">{children}</div>
    </div>
  );
}
