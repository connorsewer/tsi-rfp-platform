import { notFound } from "next/navigation";
import { duplicateCandidates, handClose } from "@/lib/rfp/close";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { RfpHeader } from "@/components/rfp/rfp-header";
import { takesWord } from "@/lib/export/takes-word";
import { ChainLine } from "@/components/rfp/chain-line";
import { lensFor } from "@/lib/rfp/stages";
import { StageBar } from "@/components/rfp/stage-bar";
import { CondenseOnScroll } from "@/components/rfp/condense-on-scroll";
import { RfpDrawer } from "@/components/rfp/rfp-drawer";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { dismissStepAction, retryStepAction } from "./chain-actions";
import { getDb } from "@/lib/domain/db";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { hiddenRfp } from "@/lib/shell/missing";
import { shownMe, myActs, myViewer, seesSuperAdminEdits } from "@/lib/shell/me";
import { signInOn } from "@/lib/shell/actor";
import { rfpDeletePreview } from "@/lib/rfp/delete";
import { CrmMatchLine } from "@/components/rfp/crm-match-line";
import { formatDeadlineTime, tsiDeadlineTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { openMatchSuggestions } from "@/lib/crm/match";
import { decideCrmMatchAction } from "@/app/work/actions";
import { CrmAddLine } from "@/components/rfp/crm-add-line";
import { canAddToCrm } from "@/lib/crm/create";
import { crm } from "@/lib/crm/zoho";
import { createCrmRecordAction, crmAccountContactsAction, previewCrmCreateAction } from "./crm-actions";
import { RecordFrame } from "@/components/rfp/record-frame";
import { TitleHandoff } from "@/components/rfp/title-handoff";
import { readInstant } from "@/lib/time/zone";

export const dynamic = "force-dynamic";

/**
 * WO-UI-04. One header block and the stage bar; nothing else repeats the stage name.
 * Full bleed so Write can run three panes edge to edge; other tabs get the usual padding
 * unless their root carries `data-page-bleed`.
 */
export default async function RfpWorkspaceLayout({ children, params }: LayoutProps<"/rfps/[rfp_id]">) {
  const signed = await shownMe();
  const { rfp_id } = await params;
  const db = getDb();
  // D-132: someone else's practice RFP reads as one that was never there (the proxy answers its 404 first).
  const frame = hiddenRfp(db, rfp_id, signed.actorId) ? null : rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const acts = (await myActs()).filter((a) => a.rfpId === rfp_id);
  const status = chainStatus(db, rfp_id, await myViewer(), new Date(), acts);
  // Retry and Dismiss on a stopped step, for anyone who can change the RFP.
  const stopAct = status.failed && signed.role !== "viewer" ? { retry: retryStepAction.bind(null, rfp_id, status.failed.job_id), dismiss: dismissStepAction.bind(null, rfp_id, status.failed.job_id) } : undefined;
  // "Same RFP?" is asked here too, so the act's link opens the question it names.
  const match = CLOSED_STATES.has(frame.rfp.lifecycle_state) ? undefined : openMatchSuggestions(db).find((m) => m.rfp_id === rfp_id);
  // D-180: an RFP converted from Intake with no CRM record says so, and offers to add it.
  const addToCrm = !match && crm().configured() && canAddToCrm(db, rfp_id);
  // D-145: only a super admin is offered Delete.
  const deletable = (await seesSuperAdminEdits()) ? rfpDeletePreview(db, rfp_id) : null;
  const remove = deletable && {
    name: deletable.rfp_name,
    goes: deletable.goes.map((g) => (g.label.startsWith("link") ? "Its link to the CRM record (the record stays in the CRM)" : `${g.count.toLocaleString()} ${g.label}`)),
    stays: "Kept: what its AI runs cost (not what they wrote), any library entries filed from its answers, and the Intake notice it came from, with its files. Nothing is sent to the CRM.",
    blocked: deletable.blocked ?? null,
  };
  // RFP details, Close and Reopen are super-admin acts (D-111); with sign-in off the admin password covers them.
  const canEdit = !signInOn() || signed.role === "super_admin";
  // D-290: the header states the deadline as relative time; the exact time, the deal owner and the decision are on the record in The RFP.
  const { rfp, decision, roster } = frame;
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const tsiAt = tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource);
  const record = [
    rfp.submission_deadline
      ? { label: "Due", value: `${formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame.deadlineSource)}${tsiAt ? ` (${tsiAt})` : ""}${frame.deadlineConfirmed ? "" : " · not confirmed"}` }
      : { label: "Due", value: "No deadline yet", muted: true },
    rfp.opportunity_owner_id ? { label: "Deal owner", value: actorName(rfp.opportunity_owner_id, names) } : { label: "Deal owner", value: "Unassigned", muted: true },
    decision
      ? { label: "Decision", value: `${label(decision.decision)} · ${actorName(decision.decision_owner_id, names)}${decision.system_recommendation !== decision.decision ? `, over the suggestion to ${label(decision.system_recommendation).toLowerCase()}` : ""}` }
      : { label: "Decision", value: "Not yet recorded", muted: true },
  ];
  // D-289: the act this RFP waits on the person for; a closed RFP waits on no one.
  const move = CLOSED_STATES.has(rfp.lifecycle_state) ? null : status.waiting;

  return (
    // On phones the whole frame scrolls, so the header scrolls away and the stage bar sticks. That holds for
    // edge-to-edge list pages (data-page-bleed) too, or their counts and toolbar leave a sliver of list.
    // Only a page of side-by-side panes (data-page-panes, Draft) keeps its own scrolling there.
    <div data-bleed className="flex h-full min-h-0 flex-col @max-xl:scroll-pt-12 @max-xl:not-has-[[data-page-panes]]:overflow-y-auto">
      <CondenseOnScroll className="shrink-0 bg-surface">
        <TitleHandoff />
        <RfpHeader frame={frame} actorId={signed.actorId} remove={remove} canEdit={canEdit} canWrite={signed.role !== "viewer" && !CLOSED_STATES.has(frame.rfp.lifecycle_state)} canTakeWord={takesWord(signed.role)} superAdmin={signed.role === "super_admin"} closeState={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? (handClose(db, rfp_id) ? "by_hand" : "outcome") : "open"} duplicates={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? [] : duplicateCandidates(db, rfp_id)} move={move} theRfp={<RfpDrawer rfpId={rfp_id} brief={rfpBrief(db, rfp_id, acts)} read={packageRead(status)} record={record} move={move} />} />
        {match && (
          <CrmMatchLine
            rfpId={rfp_id}
            recordId={match.zoho_record_id}
            crm={[match.crm_number, `“${match.crm_name}”`, match.crm_issuer, match.crm_due && `due ${formatDeadlineTime(match.crm_due, null)}`].filter(Boolean).join(" · ")}
            canAnswer={signed.role !== "viewer"}
            decide={decideCrmMatchAction}
          />
        )}
        {addToCrm && <CrmAddLine rfpId={rfp_id} canAdd={signed.role !== "viewer"} preview={previewCrmCreateAction} contacts={crmAccountContactsAction} create={createCrmRecordAction} />}
      </CondenseOnScroll>
      {/* On phones only the stage's views stay at the top (StageBar); the stages and the working line scroll away with the header. The frame's scroll padding keeps a row scrolled into view clear of that pinned row. */}
      <div className="sticky top-0 z-20 shrink-0 bg-surface @max-xl:contents">
        {/* A closed RFP runs no steps, so the stage bar carries no working line. */}
        <StageBar rfpId={rfp_id} facts={frame.facts} counts={frame.counts} background={lensFor(signed.role, frame.facts).background} status={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? undefined : <ChainLine status={status} act={stopAct} />} />
      </div>
      {/* D-198: "Skip to content" lands here, on the stage's work, past the header and the stage bar. */}
      <div id="work" tabIndex={-1} aria-label="Work" className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-5 @max-xl:order-2 pb-10 outline-none @xl:px-rfp has-[[data-page-bleed]]:p-0 @xl:has-[[data-page-bleed]]:overflow-hidden @max-xl:not-has-[[data-page-panes]]:flex-none @max-xl:not-has-[[data-page-panes]]:overflow-visible @max-xl:has-[[data-page-panes]]:overflow-hidden">
        <RecordFrame closed={CLOSED_STATES.has(frame.rfp.lifecycle_state)} deadline={readInstant(rfp.submission_deadline, rfp.submission_timezone)?.toISOString() ?? null}>{children}</RecordFrame>
      </div>
    </div>
  );
}
