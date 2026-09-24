import { notFound } from "next/navigation";
import { handClose } from "@/lib/rfp/close";
import { CLOSED_STATES } from "@/lib/rfp/portfolio-views";
import { RfpHeader } from "@/components/rfp/rfp-header";
import { ChainLine } from "@/components/rfp/chain-line";
import { StageBar } from "@/components/rfp/stage-bar";
import { RfpDrawer } from "@/components/rfp/rfp-drawer";
import { StageNext } from "@/components/rfp/stage-next";
import { chainStatus } from "@/lib/chain/status";
import { getDb } from "@/lib/domain/db";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrame } from "@/lib/rfp/frame";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { openActs } from "@/lib/today/acts";
import { lastBid } from "@/lib/write/last-time";
import { zohoLine } from "@/lib/rfp/zoho-tracked";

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
  const acts = openActs(db, DEMO_ACTOR_ID).filter((a) => a.rfpId === rfp_id);
  const status = chainStatus(db, rfp_id, DEMO_ACTOR_ID, new Date(), acts);

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 bg-surface">
        <RfpHeader frame={frame} actorId={DEMO_ACTOR_ID} lastBid={lastBid(db, rfp_id)} zoho={zohoLine(db, rfp_id)} closeState={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? (handClose(db, rfp_id) ? "by_hand" : "outcome") : "open"} theRfp={<RfpDrawer rfpId={rfp_id} brief={rfpBrief(db, rfp_id, acts)} />} />
        <StageBar rfpId={rfp_id} facts={frame.facts} counts={frame.counts} status={<ChainLine status={status} />} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-10 sm:px-6 has-[[data-page-bleed]]:overflow-hidden has-[[data-page-bleed]]:p-0">
        {children}
        <StageNext rfpId={rfp_id} facts={frame.facts} waiting={status.waiting} />
      </div>
    </div>
  );
}
