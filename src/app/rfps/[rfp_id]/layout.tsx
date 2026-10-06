import { notFound } from "next/navigation";
import { duplicateCandidates, handClose } from "@/lib/rfp/close";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { RfpHeader } from "@/components/rfp/rfp-header";
import { ChainLine } from "@/components/rfp/chain-line";
import { StageBar } from "@/components/rfp/stage-bar";
import { RfpDrawer } from "@/components/rfp/rfp-drawer";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { dismissStepAction, retryStepAction } from "./chain-actions";
import { getDb } from "@/lib/domain/db";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { me, myActs, myViewer, seesSuperAdminEdits } from "@/lib/shell/me";
import { DeleteRecord } from "@/components/shell/delete-record";
import { deleteRfpAction } from "@/app/work/delete-actions";
import { rfpDeletePreview } from "@/lib/rfp/delete";

export const dynamic = "force-dynamic";

/**
 * WO-UI-04. One header block and the stage bar; nothing else repeats the stage name.
 * Full bleed so Write can run three panes edge to edge; other tabs get the usual padding
 * unless their root carries `data-page-bleed`.
 */
export default async function RfpWorkspaceLayout({ children, params }: LayoutProps<"/rfps/[rfp_id]">) {
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const acts = (await myActs()).filter((a) => a.rfpId === rfp_id);
  const status = chainStatus(db, rfp_id, await myViewer(), new Date(), acts);
  // A5-08: Retry and Dismiss on a stopped step, for anyone who can change the RFP.
  const stopAct = status.failed && signed.role !== "viewer" ? { retry: retryStepAction.bind(null, rfp_id, status.failed.job_id), dismiss: dismissStepAction.bind(null, rfp_id, status.failed.job_id) } : undefined;
  // D-145: only a super admin is offered Delete.
  const deletable = (await seesSuperAdminEdits()) ? rfpDeletePreview(db, rfp_id) : null;
  const remove = deletable && (
    <DeleteRecord
      what="RFP"
      name={deletable.rfp_name}
      goes={deletable.goes.map((g) => (g.label.startsWith("link") ? "Its link to the CRM record (the record stays in the CRM)" : `${g.count.toLocaleString()} ${g.label}`))}
      stays="Kept: the AI spend it used, any library entries filed from its answers, and the Intake notice it came from. Nothing is sent to the CRM."
      id={rfp_id}
      idField="rfp_id"
      act={deleteRfpAction}
      after="/rfps"
      blocked={deletable.blocked}
      className="text-muted-foreground sm:mr-auto"
    />
  );

  return (
    // P5 (audit U3-07): on phones the whole frame scrolls, so the header scrolls away and the stage bar sticks.
    // Split-pane pages (data-page-bleed) keep their own scrolling, header fixed, as on wider screens.
    <div data-bleed className="flex h-full min-h-0 flex-col @max-xl:not-has-[[data-page-bleed]]:overflow-y-auto">
      <div className="shrink-0 bg-surface">
        <RfpHeader frame={frame} actorId={signed.actorId} remove={remove} closeState={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? (handClose(db, rfp_id) ? "by_hand" : "outcome") : "open"} duplicates={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? [] : duplicateCandidates(db, rfp_id)} theRfp={<RfpDrawer rfpId={rfp_id} brief={rfpBrief(db, rfp_id, acts)} read={packageRead(status)} />} />
      </div>
      <div className="sticky top-0 z-20 shrink-0 bg-surface">
        <StageBar rfpId={rfp_id} facts={frame.facts} counts={frame.counts} status={<ChainLine status={status} act={stopAct} />} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-10 @xl:px-rfp @max-xl:not-has-[[data-page-bleed]]:flex-none @max-xl:not-has-[[data-page-bleed]]:overflow-visible has-[[data-page-bleed]]:overflow-hidden has-[[data-page-bleed]]:p-0">
        {children}
      </div>
    </div>
  );
}
