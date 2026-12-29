import { mayAdminister, mayEdit } from "@/lib/auth/may";
import { notFound } from "next/navigation";
import { duplicateCandidates, handClose } from "@/lib/rfp/close";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { startCount } from "@/lib/rfp/tab-counts";
import { RfpHeader } from "@/components/rfp/rfp-header";
import { exportTakes } from "@/lib/export/send-page";
import { takesWord } from "@/lib/export/takes-word";
import { ChainLine } from "@/components/rfp/chain-line";
import { ChainWatch } from "@/components/rfp/chain-watch";
import { lensFor } from "@/lib/rfp/stages";
import { StageBar } from "@/components/rfp/stage-bar";
import { LiteBar } from "@/components/rfp/lite-bar";
import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";
import { CondenseOnScroll } from "@/components/rfp/condense-on-scroll";
import { RfpDrawer } from "@/components/rfp/rfp-drawer";
import { chainStatus } from "@/lib/chain/status";
import { packageRead, workingWords } from "@/lib/chain/status-words";
import { dismissStepAction, retryStepAction } from "./chain-actions";
import { getDb } from "@/lib/domain/db";
import { SLOW_READ_MS, timed } from "@/lib/log/timed";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { hiddenRfp } from "@/lib/shell/missing";
import { shownMe, myRfpActs, myViewer, seesSuperAdminEdits } from "@/lib/shell/me";
import { signInOn } from "@/lib/shell/actor";
import { isMyMove } from "@/lib/today/acts";
import { rfpDeletePreview } from "@/lib/rfp/delete";
import { CrmMatchLine } from "@/components/rfp/crm-match-line";
import { formatDeadlineTime } from "@/components/rfp/dates";
import { onRecord } from "@/components/rfp/on-record";
import { openMatchSuggestions } from "@/lib/crm/match";
import { decideCrmMatchAction } from "@/app/work/actions";
import { CrmAddLine } from "@/components/rfp/crm-add-line";
import { canAddToCrm } from "@/lib/crm/create";
import { crm } from "@/lib/crm/zoho";
import { createCrmRecordAction, crmAccountContactsAction, previewCrmCreateAction } from "./crm-actions";
import { RecordFrame } from "@/components/rfp/record-frame";
import { TitleHandoff } from "@/components/rfp/title-handoff";
import { readInstant } from "@/lib/time/zone";
import { groupedLines, linesByView, listsOpenWork, rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";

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
  const frame = hiddenRfp(db, rfp_id, signed.actorId) ? null : timed("rfp", "frame read", () => rfpFrameForPage(db, rfp_id), () => ({ rfp_id }), SLOW_READ_MS);
  if (!frame) notFound();
  const acts = await timed("rfp", "acts read", () => myRfpActs(rfp_id), () => ({ rfp_id }), SLOW_READ_MS);
  const viewer = await myViewer();
  const status = timed("rfp", "chain read", () => chainStatus(db, rfp_id, viewer, new Date(), acts), () => ({ rfp_id }), SLOW_READ_MS);
  // Retry and Dismiss on a stopped step, for anyone who can change the RFP.
  const stopAct = status.failed && signed.role !== "viewer" ? { retry: retryStepAction.bind(null, rfp_id, status.failed.job_id), dismiss: dismissStepAction.bind(null, rfp_id, status.failed.job_id) } : undefined;
  // "Same RFP?" is asked here too, so the act's link opens the question it names.
  const match = CLOSED_STATES.has(frame.rfp.lifecycle_state) ? undefined : timed("rfp", "CRM match read", () => openMatchSuggestions(db), () => ({ rfp_id }), SLOW_READ_MS).find((m) => m.rfp_id === rfp_id);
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
  // Adding a person is a super-admin act (D-111); with sign-in off the admin password covers it. Close and Reopen are any writer's (D-545).
  const canAdminister = !signInOn() || mayAdminister(signed.role);
  // D-290: the header states the deadline as relative time; the exact time, the deal owner and the decision are on the record in The RFP.
  const record = onRecord(frame, undefined, teamFeaturesOn());
  const { rfp } = frame;
  // D-289: the act this RFP waits on the person for; a closed RFP waits on no one.
  const waiting = CLOSED_STATES.has(rfp.lifecycle_state) ? null : status.waiting;
  const move = waiting && { ...waiting, alsoOn: exportTakes(db, rfp_id, waiting.id) ? `/rfps/${rfp_id}/export` : null };
  // A closed RFP runs no steps, so its bar carries no working line.
  const working = CLOSED_STATES.has(rfp.lifecycle_state) ? undefined : <ChainLine rfpId={rfp_id} status={status} act={stopAct} />;
  const view = await myRfpViewChoice();
  // D-481 step 3: from drafting to the send, the header's chip, its drawer and the stage bar read the RFP's open work.
  const lines = listsOpenWork(rfp.lifecycle_state) ? rfpOpenWork(db, rfp_id, { viewer: new Set([signed.actorId, ...(signed.personId ? [signed.personId] : [])]) }).lines : null;
  const openWork = lines && {
    count: lines.length,
    groups: groupedLines(lines).map((g) => ({ key: g.key, words: g.words, lines: g.lines.map((l) => ({ key: l.key, words: l.words, can: l.can, when: l.when, place: l.place })) })),
  };
  const openBy = lines ? linesByView(lines, teamFeaturesOn()) : null;

  return (
    // On phones the whole frame scrolls, so the header scrolls away and the stage bar sticks. That holds for
    // edge-to-edge list pages (data-page-bleed) too, or their counts and toolbar leave a sliver of list.
    // Only a page of side-by-side panes (data-page-panes, Draft) keeps its own scrolling there.
    <div data-bleed className="flex h-full min-h-0 flex-col @max-xl:scroll-pt-12 @max-xl:[--pin-top:2.25rem] @max-xl:pointer-coarse:[--pin-top:2.75rem] @max-xl:not-has-[[data-page-panes]]:overflow-y-auto">
      <CondenseOnScroll className="shrink-0 bg-surface">
        <TitleHandoff />
        <RfpHeader frame={frame} actorId={signed.actorId} personId={signed.personId} remove={remove} canAdminister={canAdminister} canClose={!signInOn() || mayEdit(signed.role)} canWrite={mayEdit(signed.role) && !CLOSED_STATES.has(frame.rfp.lifecycle_state)} canTakeWord={takesWord(signed.role)} closeState={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? (handClose(db, rfp_id) ? "by_hand" : "outcome") : "open"} duplicates={CLOSED_STATES.has(frame.rfp.lifecycle_state) ? [] : duplicateCandidates(db, rfp_id)} move={move} ownAct={acts.some(isMyMove)} otherView={view === "lite" ? "full" : "lite"} openWork={openWork} theRfp={<RfpDrawer rfpId={rfp_id} brief={rfpBrief(db, rfp_id, acts)} read={packageRead(status)} record={record} move={move} />} />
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
      {/* On phones only the stage's views stay at the top (StageBar); the stages and the working line scroll away with the header. The frame's scroll padding keeps a row scrolled into view clear of that pinned row, and --pin-top is where a sticky bar in the work stops (D-653): under that row (36 px, 44 on a touch screen), or at the top of the work's padding. */}
      <div className="sticky top-0 z-20 shrink-0 bg-surface @max-xl:contents">
        {/* D-516: the one place Lite or Full is applied. Both bars read one table of views (stages.ts); the pages under them are the same. */}
        {view === "lite" ? (
          <LiteBar rfpId={rfp_id} has={{ matrix: frame.rfp.matrix_on }} status={working} startCount={startCount(db, rfp_id).total} />
        ) : (
          <StageBar rfpId={rfp_id} facts={frame.facts} counts={frame.counts} has={{ matrix: frame.rfp.matrix_on }} background={lensFor(signed.role, frame.facts).background} status={working} open={openBy?.stages} />
        )}
      </div>
      {/* D-198: "Skip to content" lands here, on the stage's work, past the header and the stage bar. */}
      <div id="work" tabIndex={-1} aria-label="Work" className="relative min-h-0 flex-1 overflow-y-auto px-4 pt-5 @xl:[--pin-top:-1.25rem] @max-xl:order-2 pb-10 outline-none @xl:px-rfp has-[[data-page-bleed]]:p-0 @xl:has-[[data-page-bleed]]:overflow-hidden @max-xl:not-has-[[data-page-panes]]:flex-none @max-xl:not-has-[[data-page-panes]]:overflow-visible @max-xl:has-[[data-page-panes]]:overflow-hidden">
        <RecordFrame closed={CLOSED_STATES.has(frame.rfp.lifecycle_state)} deadline={readInstant(rfp.submission_deadline, rfp.submission_timezone)?.toISOString() ?? null}><ChainWatch on={!!working && !!workingWords(status)}>{children}</ChainWatch></RecordFrame>
      </div>
    </div>
  );
}
