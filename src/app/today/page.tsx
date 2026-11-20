import { AutoRefresh } from "@/components/extract/auto-refresh";
import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";
import { liteToday } from "@/lib/today/lite-today";
import { LiteTodayView } from "@/components/today/lite-today";
import { isDone } from "@/lib/rfp/lifecycle";
import { ActSettle } from "@/components/today/act-settle";
import { AfterAct } from "@/components/tsi/human-act";
import { monthDayTime, timeOfDay, weekdayMonthDay } from "@/lib/format/date";
import { redirect } from "next/navigation";
import { ArrowUpRight, ChevronLeft } from "lucide-react";
import Link from "@/components/ui/link";
import { TextLink } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { formatDeadlineTime, tsiDeadlineTime } from "@/components/rfp/dates";
import { currentStage, STAGES } from "@/components/rfp/stages";
import { StatePill } from "@/components/tsi/state-pill";
import { ActBar, DetailScroll } from "@/components/today/act-parts";
import { WriterBriefCard } from "@/components/write/writer-brief";
import { writerBrief } from "@/lib/write/brief";
import { AnswersInlineForm } from "@/components/today/answers-inline-form";
import { AttestInlineForm } from "@/components/today/attest-inline-form";
import { ConfirmFieldsForm } from "@/components/today/confirm-fields-form";
import { GatesInlineForm } from "@/components/today/gates-inline-form";
import { Workbench, WorkbenchHead } from "@/components/tsi/workbench";
import { IntakeInlineForm } from "@/components/today/intake-inline-form";
import { LibraryReviewForm } from "@/components/today/library-review-form";
import { RecheckPackets } from "@/components/today/recheck-packets";
import { packetsToSend } from "@/lib/library/recheck-packets";
import { makeRecheckPacket } from "./recheck-actions";
import { OwnerInlineForm } from "@/components/today/owner-inline-form";
import { DirectoryGapsForm } from "@/components/today/directory-gaps-form";
import { moveLeaverWork, nameDirectoryPerson } from "./directory-actions";
import { content_items, people, rfp_opportunities } from "@/lib/domain/schema";
import { SetupCard, type SetupStep } from "@/components/today/setup-card";
import { PracticeOffer, TourOffer, TourResume, Welcome } from "@/components/today/welcome";
import { activePractice } from "@/lib/tour/practice";
import { gettingStarted, type ChecklistItem } from "@/lib/tour/checklist";
import { GettingStartedCard } from "@/components/today/getting-started";
import { tourSampleRfp } from "@/lib/tour/sample";
import { onboardingFor, welcomeRetired } from "@/lib/tour/onboarding";
import { chapter, chapterStart, chaptersFor, parseTour, stepStart, tourResume, walksSample, type ChapterKey } from "@/lib/tour/steps";
import { lockedAccounts, type Me } from "@/lib/auth/accounts";
import { count, eq } from "drizzle-orm";
import { rfpShortName } from "@/components/rfp/short-name";
import { directoryGaps, leaversWithWork } from "@/lib/people/directory";
import { LinkPreview, StageActDetail } from "@/components/today/stage-acts";
import { Tip } from "@/components/tsi/tip";
import { ActQueue, DoneQueue, OrderRule, QueueHead, todayHref, type TodayView } from "@/components/today/queue";
import { TodayKeys } from "@/components/today/today-keys";
import { AskFoot } from "@/components/today/ask-foot";
import { askOn } from "@/lib/ask/flag";
import { confirmExtractedField, markFieldNotStated } from "@/app/rfps/[rfp_id]/extraction/actions";
import { attest, confirmChecks, setMethodAction } from "@/app/rfps/[rfp_id]/package/actions";
import { recordTrustDecision } from "@/app/content/[id]/actions";
import { addRoutePerson, addToRfp, convert, review, routeLinkAgain } from "@/app/intake/actions";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { openRfps } from "@/lib/intake/addenda";
import { routeChoices } from "@/lib/intake/intake-view";
import { approveAnswer, sendAnswerBack } from "@/app/rfps/[rfp_id]/review/actions";
import { runGovernanceChecks } from "@/app/rfps/[rfp_id]/drafting/governance-actions";
import { recordGateDisposition, recordSuggestedGatesAction, unrecordSuggestedGatesAction } from "@/app/rfps/[rfp_id]/requirements/actions";
import { assignOwner, decideCrmMatchAction, settlePastDeadlineAction } from "@/app/work/actions";
import { CrmMatchForm } from "@/components/today/crm-match-form";
import { openMatchSuggestions } from "@/lib/crm/match";
import { PastDeadlineForm } from "@/components/today/past-deadline-form";
import { UnlockForm } from "@/components/today/unlock-form";
import { unlockAccountAction } from "@/app/settings/people/account-actions";
import { freshnessChecks } from "@/lib/freshness/checks";
import { getDb } from "@/lib/domain/db";
import { stageCard, triageDefaults } from "@/lib/ingest/stage-checks";
import { finalQaStatus } from "@/lib/export/final-qa";
import { StageChecks } from "@/components/package/stage-checks";
import { emailOn } from "@/lib/email/setting";
import { ACT_REQUEST_HINT, openRequestViews } from "@/lib/agent/requests";
import { AgentRequestCard } from "@/components/agents/agent-request-card";
import { OutsideWords } from "@/components/tsi/outside-words";
import { rfpFrame, type RfpFrame } from "@/lib/rfp/frame";
import { shownMe, myActs, myViewer } from "@/lib/shell/me";
import { expertReminders, reminderText, remindersFor } from "@/lib/review/reminders";
import { senderName } from "@/lib/review/reminder-actions";
import { dueWords as dueWordsAt } from "@/lib/review/due-choice";
import { hasOpenPage } from "@/lib/review/expert-page";
import { ExpertRemind } from "@/components/today/expert-remind";
import { copyExpertReminder } from "./remind-actions";
import { DepartmentRemind } from "@/components/today/department-remind";
import { departmentReminders, openItems, reminderText as departmentReminderText, replyWords as departmentReplyWords } from "@/lib/people/department-asks";
import { copyDepartmentReminder } from "@/app/people/departments/actions";
import { newExpertPageAction } from "@/app/settings/people/actions";
import { signInOn, TEAM_QUEUE } from "@/lib/shell/actor";
import { asViewer, doneToday, nextDueDate, type Act, type DoneAct, type Viewer } from "@/lib/today/acts";
import { TODAY_VIEWS, facetKey, todayQueue } from "@/lib/today/queue";
import { answersInReview, confirmFieldsDetail, gatesToDecide, intakeQueue, libraryReviewQueue } from "@/lib/today/detail";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { LateMark } from "@/components/tsi/deadline-chip";
import { shownZone } from "@/lib/time/request-zone";
import { firstName } from "@/lib/text/first-name";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Today · Signet" };
export const dynamic = "force-dynamic";


function DetailHead({ act, frame, now }: { act: Act; frame: RfpFrame | null; now: Date }) {
  // The same stage the RFPs list and the stage bar name, from the lifecycle state.
  const stageKey = frame ? currentStage(frame.facts) : null;
  const stage = stageKey ? STAGES.find((s) => s.key === stageKey) : null;
  const rfp = frame?.rfp;
  const tsiAt = rfp ? tsiDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame?.deadlineSource) : null;
  // Once it is sent or closed the deadline is behind the bid, not late (D-497 Design): no Late mark on a sent RFP's acts.
  const due = rfp?.submission_deadline && !isDone(rfp.lifecycle_state) ? deadlineState(rfp.submission_deadline, rfp.submission_timezone, now) : null;
  return (
    <>
      <WorkbenchHead
        title={act.title}
        meta={
          <>
            {rfp ? <span className="min-w-0">{rfp.rfp_name}</span> : <span>{act.stage}</span>}
            {act.reminder ? (
              // A reminder's own date is the one that matters here, not the submission's.
              <span className="tabular-nums">
                {act.reminder.what} <span className="font-semibold text-foreground">{formatDeadlineTime(act.reminder.at, act.reminder.zone)}</span>
              </span>
            ) : rfp?.submission_deadline && (
              <span className="tabular-nums">
                Submission <span className="font-semibold text-foreground">{formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, frame?.deadlineSource)}</span>
                {tsiAt && ` (${tsiAt})`}
                {due && (due.kind === "late" ? <> · <LateMark size="sm" words={due.words} className="align-[-0.2em]" /></> : ` · ${due.words}`)}
              </span>
            )}
            {stage && (
              <span className="inline-flex items-center gap-1.5">
                Stage <StatePill>{stage.label}</StatePill>
              </span>
            )}
          </>
        }
        // An intake item's own "Open in Intake" sits in its form; one link, not two (P-12).
        aside={
          act.href && act.formKind !== "classify_intake" && act.formKind !== "remind_department" && !act.reminder ? (
            <Button variant="ghost" size="sm" render={<Link href={act.href} />} nativeButton={false}>
              <ArrowUpRight aria-hidden />
              Open {act.stage}
            </Button>
          ) : undefined
        }
      />
      {/* Why the act is here reads as the head's secondary line, not a banner. */}
      <p className="mt-2 max-w-measure text-table text-pretty text-muted-foreground">
        <span className="sr-only">Why this is here: </span>
        {act.evidenceSummary}
      </p>
    </>
  );
}

/** Acts that send a writer to write: the pane shows the RFP's brief beside them. */
const WRITING_ACTS = new Set<Act["kind"]>(["draft_assigned", "section_returned"]);

function ActDetail({ act, now, actor, actorId, personId, nextHref, canAddPeople = false, viewer, acts }: { act: Act; now: Date; actor: string; actorId: string; personId: string; nextHref: string; canAddPeople?: boolean; viewer: string | Viewer; acts: Act[] }) {
  const db = getDb();
  const frame = act.rfpId ? rfpFrame(db, act.rfpId) : null;
  const head = <DetailHead act={act} frame={frame} now={now} />;

  if (act.running) {
    return (
      <>
        <DetailScroll>
          {head}
          <p className="mt-4 text-table text-activity" role="status">
            {act.running}. The form opens when the job finishes.
          </p>
        </DetailScroll>
        <ActBar actor={actor} />
      </>
    );
  }

  if (act.formKind === "confirm_fields" && act.rfpId) {
    const detail = confirmFieldsDetail(db, act.rfpId);
    const byActor = detail.confirmedBy.get(actorId) ?? 0;
    const settledLine = detail.settled
      ? `${detail.settled} ${detail.settled === 1 ? "field" : "fields"} already found or confirmed${byActor ? ` (${byActor} by ${actor})` : ""}`
      : null;
    return (
      <ConfirmFieldsForm
        rfpId={act.rfpId}
        actorId={actorId}
        actorName={actor}
        fields={detail.open}
        rfpZone={detail.rfpZone}
        settledLine={settledLine}
        fieldsHref={act.href}
        nextHref={nextHref}
        head={head}
        confirm={confirmExtractedField}
        notStated={markFieldNotStated}
      />
    );
  }
  if (act.formKind === "freshness") {
    return (
      <>
        <DetailScroll>
          {head}
          <ul className="mt-5 grid max-w-2xl gap-2">
            {freshnessChecks(db).map((f) => (
              <li key={f.id} className="flex items-baseline justify-between gap-4 border-b border-border pb-2 text-table">
                <span>
                  <span className="font-semibold">{f.rfp_name}</span> <span className="text-muted-foreground">{f.text}</span>
                </span>
                <Link href={f.href} className="shrink-0 text-activity hover:underline focus-visible:focus-ring">
                  Open
                </Link>
              </li>
            ))}
          </ul>
        </DetailScroll>
        <ActBar actor={actor} note={<>Each one is fixed where it lives. This list clears itself when the records agree.</>} />
      </>
    );
  }
  if (act.formKind === "crm_match" && act.rfpId) {
    const m = openMatchSuggestions(db).find((x) => `crm_match:${x.zoho_record_id}` === act.id);
    const rfp = m ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, m.rfp_id)).get() : undefined;
    if (m && rfp) {
      return (
        <CrmMatchForm
          rfpId={rfp.rfp_id}
          recordId={m.zoho_record_id}
          actorName={actor}
          here={{ name: rfp.rfp_name, issuer: rfp.issuer_name, due: formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone) }}
          crm={{ name: m.crm_name, issuer: m.crm_issuer, due: formatDeadlineTime(m.crm_due, null), extra: m.copy_rfp_id ? "The CRM sync already added it as a separate RFP" : null }}
          head={head}
          decide={decideCrmMatchAction}
        />
      );
    }
  }
  if (act.formKind === "unlock_account") {
    const l = lockedAccounts(db).find((x) => `sign_in_locked:${x.personId}` === act.id);
    if (l) return <UnlockForm personId={l.personId} name={l.name} actorName={actor} head={head} unlock={unlockAccountAction} />;
  }
  if (act.formKind === "past_deadline" && act.rfpId) {
    return <PastDeadlineForm rfpId={act.rfpId} actorName={actor} nextHref={nextHref} head={head} settle={settlePastDeadlineAction} />;
  }
  if (act.formKind === "assign_owner" && act.rfpId) {
    return <OwnerInlineForm rfpId={act.rfpId} actorId={actorId} actorName={actor} roster={frame?.roster ?? []} nextHref={nextHref} head={head} assign={assignOwner} />;
  }
  if (act.formKind === "attest_package" && act.rfpId) {
    return <AttestInlineForm rfpId={act.rfpId} actorId={actorId} actorName={actor} defaults={triageDefaults(db, act.rfpId)} nextHref={nextHref} head={head} submit={attest} />;
  }
  if (act.formKind === "stage_checks" && act.rfpId) {
    // D-151: each check is its own Done, right here; the act clears once the stage's checks are met.
    const qa = finalQaStatus(db, act.rfpId);
    const card = stageCard(db, act.rfpId, qa.state === "ready" ? "draft" : qa.state === "in_qa" ? "review" : "submit");
    return (
      <>
        <DetailScroll>
          {head}
          {card && (
            <div className="mt-4">
              <StageChecks rfpId={act.rfpId} {...card} confirm={confirmChecks} setMethod={setMethodAction} />
            </div>
          )}
        </DetailScroll>
        <ActBar actor={actor} note={<>Each check records as <span className="text-foreground">{actor}</span>, with today&rsquo;s date</>}>
          <Button variant="outline" render={<Link href={act.href} />} nativeButton={false}>
            Open in {act.stage}
          </Button>
        </ActBar>
      </>
    );
  }
  if (act.formKind === "decide_gates" && act.rfpId) {
    return (
      <GatesInlineForm
        rfpId={act.rfpId}
        actorId={actorId}
        actorName={actor}
        gates={gatesToDecide(db, act.rfpId)}
        nextHref={nextHref}
        head={head}
        record={recordGateDisposition}
        suggested={{ record: recordSuggestedGatesAction, unrecord: unrecordSuggestedGatesAction }}
      />
    );
  }
  if (act.formKind === "review_answers" && act.rfpId) {
    const answers = answersInReview(db, act.rfpId);
    if (answers.length > 0) {
      return (
        <>
          {/* Checks run in the background; the pane re-reads until they land. */}
          <AutoRefresh active={answers.some((a) => a.checking)} />
          <AnswersInlineForm
          rfpId={act.rfpId}
          answers={answers}
          actorName={actor}
          writeHref={`/rfps/${act.rfpId}/drafting`}
          nextHref={nextHref}
          head={head}
          approve={approveAnswer}
          sendBack={sendAnswerBack}
          runChecks={runGovernanceChecks}
          />
        </>
      );
    }
  }
  if (act.formKind === "library_review") {
    const { items, total } = libraryReviewQueue(db, act.id, act.id.slice(act.id.indexOf(":") + 1));
    // D-029: the recheck act also offers one link per owner, for the library holder.
    const packets =
      act.kind === "recheck_library" && act.id === "recheck_library:library"
        ? packetsToSend(db).map((p) => ({ owner_id: p.owner_id, owner_name: p.owner_name, count: p.items.length, out: p.out }))
        : [];
    // PR 8: the form's own step line and the entry's title head the pane; the recheck act adds its links per owner.
    const withPackets = act.kind === "recheck_library" && act.id === "recheck_library:library" ? <RecheckPackets owners={packets} make={makeRecheckPacket} /> : undefined;
    if (items.length > 0) return <LibraryReviewForm items={items} total={total} actorName={actor} nextHref={nextHref} head={withPackets} action={recordTrustDecision} />;
  }
  if (act.formKind === "directory_gaps") {
    const roster = db.select({ id: people.person_id, name: people.name }).from(people).orderBy(people.name).all();
    return <DirectoryGapsForm gaps={directoryGaps(db)} leavers={leaversWithWork(db)} people={roster} actorName={actor} head={head} name={nameDirectoryPerson} move={moveLeaverWork} />;
  }
  if (act.formKind === "classify_intake") {
    return <IntakeInlineForm items={act.kind === "routed_intake" ? intakeQueue(db, [act.id.slice("routed_intake:".length)]) : intakeQueue(db)} rfps={openRfps(db)} people={routeChoices(db)} actorName={actor} nextHref={nextHref} head={head} actions={{ review, convert, addToRfp, addRoutePerson }} canAddPeople={canAddPeople} routeAgain={routeLinkAgain} />;
  }
  if (act.formKind === "stage_form") {
    const form = StageActDetail({ db, act, actor, actorId, nextHref, head });
    if (form) return form;
  }
  if (act.formKind === "agent_request") {
    const request = openRequestViews(db).find((r) => `agent_request:${r.request_id}` === act.id);
    if (request) {
      return (
        <>
          <DetailScroll>
            {head}
            <p className="mt-4 text-table text-muted-foreground">
              {request.kind === "approve_answers"
                ? "Each answer is approved as you, with the usual checks. One that cannot be approved is named back to the agent."
                : request.act?.pressable
                  ? ACT_REQUEST_HINT
                  : (
                    <>
                      Do this on its page, then mark it done here. The agent sees how it ended.
                      {request.act?.stale && <span className="mt-1 block">{request.act.stale}</span>}
                    </>
                  )}
            </p>
            {request.rationale && (
              <OutsideWords from="the agent's" className="mt-3">
                {request.rationale}
              </OutsideWords>
            )}
          </DetailScroll>
          <ActBar actor={actor}>
            <AgentRequestCard r={request} actionsOnly />
          </ActBar>
        </>
      );
    }
  }
  if (act.formKind === "remind_expert") {
    // D-304: this person's reminders; the "more" row holds the ones past the first few.
    const v = asViewer(viewer);
    const mine = v.ids.includes(TEAM_QUEUE) ? expertReminders(db, now) : remindersFor(db, v.ids, now);
    const shownIds = new Set(acts.filter((a) => a.kind === "remind_expert" && a.id !== "remind_expert:more").map((a) => a.id));
    const picked = act.id === "remind_expert:more" ? mine.filter((r) => !shownIds.has(`remind_expert:${r.person_id}`)) : mine.filter((r) => `remind_expert:${r.person_id}` === act.id);
    const sender = senderName(db, { actor_id: actorId, person_id: personId });
    if (picked.length) {
      const items = picked.map((r) => ({
        person_id: r.person_id,
        name: r.name,
        text: reminderText(db, r, sender, now),
        asks: r.asks.map((a) => ({ rfp_name: a.rfp_name, what: a.what, due: dueWordsAt(a.due_at), overdue: a.overdue })),
        copied: r.copied_at ? `You copied the reminder on ${weekdayMonthDay(r.copied_at)} at ${timeOfDay(r.copied_at)}.` : null,
        linkOpens: hasOpenPage(db, r.person_id, now),
      }));
      return <ExpertRemind items={items} head={head} actor={actor} copy={copyExpertReminder} make={newExpertPageAction} />;
    }
  }
  if (act.formKind === "remind_department") {
    // D-409: this person's late items with one department; the message covers every open item with it, as its page does.
    const v = asViewer(viewer);
    const team = v.ids.includes(TEAM_QUEUE);
    const department_id = act.id.slice("remind_department:".length);
    const r = departmentReminders(db, { viewer: team ? null : v.ids[v.ids.length - 1], now }).find((x) => x.department_id === department_id && (team || v.ids.includes(x.remind)));
    if (r) {
      const all = openItems(db, { viewer: team ? null : actorId, department_id, now });
      const sender = senderName(db, { actor_id: actorId, person_id: personId });
      return (
        <DepartmentRemind
          departmentId={department_id}
          name={r.name}
          head={head}
          items={all.map((i) => ({ id: i.department_ask_id, rfp_name: i.rfp_short, label: i.label, due: departmentReplyWords(i), late: i.late }))}
          text={departmentReminderText(r.name, all, sender)}
          copied={r.copied_at ? `You copied the reminder on ${weekdayMonthDay(r.copied_at)} at ${timeOfDay(r.copied_at)}.` : null}
          copy={copyDepartmentReminder}
        />
      );
    }
  }
  if (act.formKind === "readonly" || (act.formKind === "stage_form" && act.waitingOn)) {
    // D-142: an expert question the app emailed gets its reminder from the app too.
    const mailing = act.kind === "waiting_sme" && emailOn(db);
    return (
      <>
        <DetailScroll>{head}</DetailScroll>
        <ActBar
          actor={act.waitingOn?.name ?? actor}
          note={
            <>
              Waiting on <span className="text-foreground">{act.waitingOn?.name ?? "someone else"}</span>.{mailing ? "" : " You send it from your own email."}
            </>
          }
        />
      </>
    );
  }
  if (act.reminder) {
    // D-259: nothing is recorded from a reminder; the bar says so and opens the page it's about.
    return (
      <>
        <DetailScroll>{head}</DetailScroll>
        <ActBar actor={actor} note="A reminder. Nothing is recorded here.">
          <Tip text={`Open ${act.stage} · O`}>
            <Button data-primary-act variant="secondary" render={<Link href={act.href} />} nativeButton={false}>
              Open {act.stage}
            </Button>
          </Tip>
        </ActBar>
      </>
    );
  }
  const brief = act.rfpId && WRITING_ACTS.has(act.kind) ? writerBrief(db, act.rfpId) : null;
  return (
    <>
      <DetailScroll>
        {head}
        {brief ? (
          // Writer view: what the bid is, beside the writing it asks for.
          <div className="grid items-start gap-x-8 @4xl:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0">
              <LinkPreview db={db} act={act} actorId={actorId} />
              <p className="mt-4 text-table text-muted-foreground">The form for this act lives in {act.stage}. It opens with the evidence beside it.</p>
            </div>
            <WriterBriefCard brief={brief} due={false} className="mt-5" />
          </div>
        ) : (
          <>
            <LinkPreview db={db} act={act} actorId={actorId} />
            <p className="mt-4 text-table text-muted-foreground">The form for this act lives in {act.stage}. It opens with the evidence beside it.</p>
          </>
        )}
      </DetailScroll>
      <ActBar
        actor={actor}
        note={
          <>
            <span className="text-foreground">{actor}</span> records this in {act.stage}
          </>
        }
      >
        <Tip text={`Open in ${act.stage} · O`}>
          <Button data-primary-act render={<Link href={act.href} />} nativeButton={false}>
            Open in {act.stage}
          </Button>
        </Tip>
      </ActBar>
    </>
  );
}

function DoneDetail({ done, actor }: { done: DoneAct; actor: string }) {
  return (
    <>
      <DetailScroll>
        <h2 className="text-title font-semibold text-balance">{done.title}</h2>
        <p className="mt-1 text-table text-muted-foreground">
          {done.objectLabel ? `${done.objectLabel} · ` : ""}
          {actor}, {monthDayTime(done.at)}
        </p>
        {done.reason && <p className="mt-4 rounded-md border border-border bg-surface-subtle px-3 py-2.5 text-table text-muted-foreground">{done.reason}</p>}
      </DetailScroll>
      {done.href && (
        <ActBar actor={actor} note={<>Recorded as <span className="text-foreground">{actor}</span></>}>
          <Button variant="outline" render={<Link href={done.href} />} nativeButton={false}>
            Open Activity
          </Button>
        </ActBar>
      )}
    </>
  );
}

/** With nothing selected the pane says so and offers the one useful move (DESIGN.md Empty states). */
function NothingOpen({ view, needs, first }: { view: TodayView; needs: number; first: string | null }) {
  // The needs view with rows beside it is missing a selection: one sentence, and the first row as its act.
  if (view === "needs" && needs > 0 && first)
    return (
      <div className="flex flex-1 flex-col items-start justify-center gap-2 px-(--gutter) py-10">
        <p className="text-table text-muted-foreground">Choose an act to read it.</p>
        <TextLink href={first} scroll={false} replace className="text-table">
          Open the first act
        </TextLink>
      </div>
    );
  return (
    <div className="flex flex-1 flex-col items-start justify-center gap-2 px-(--gutter) py-10">
      <p className="text-table text-muted-foreground">{view === "done" ? "Acts you record today collect here." : needs > 0 ? "Nothing open." : "Nothing waits on you."}</p>
      {needs > 0 ? (
        <TextLink href={todayHref("needs")} className="text-table">
          {needs === 1 ? "1 act needs you" : `${needs} acts need you`}
        </TextLink>
      ) : (
        <TextLink href="/rfps" className="text-table">
          Open RFPs
        </TextLink>
      )}
    </div>
  );
}

function Empty({ view, nextDue }: { view: TodayView; nextDue: string | null }) {
  const text = view === "needs" ? "Nothing needs you right now." : view === "waiting" ? "Nothing is waiting on anyone else." : "You have not recorded anything today.";
  return (
    <div className="px-(--gutter) py-8 text-table">
      <p className="text-foreground">{text}</p>
      {/* DESIGN.md Empty states: every view's empty line ends in the one act. */}
      {(
        <p className="mt-1 text-muted-foreground">
          {view === "needs" ? (nextDue ? `Next due across RFPs: ${weekdayMonthDay(nextDue)}. ` : "No RFP has a date coming up. ") : null}
          <Link href="/rfps" className="prose-link focus-visible:focus-ring">
            Open RFPs
          </Link>
        </p>
      )}
    </div>
  );
}

const ROLE_LINE: Record<Me["role"], string> = {
  super_admin: "You run the workspace: the team, the rules the AI works to, and every RFP from intake to debrief. Your work is listed here, soonest due first.",
  writer: "You will draft, review and approve answers. Your work is listed here on Today, soonest due first. You can do each task on this page.",
  viewer: "You can see every RFP, the library and how bids are going. Nothing you open here can be changed by accident.",
};


/** D-131. The welcome for a first visit, then a line to pick the tour back up; nothing once neither applies. */
function GettingStarted({
  me: who,
  started,
  sample,
  practiceRfp,
  offerPractice,
  checklist,
  retired,
}: {
  me: Me;
  started: ReturnType<typeof onboardingFor>;
  /** Rule 17: an act recorded or three days shown; the welcome gives way to one line. */
  retired: boolean;
  sample: string | null;
  practiceRfp: string | null;
  offerPractice: "start" | "again" | null;
  /** D-133: the person's first acts; null while the workspace's own setup comes first. */
  checklist: ChecklistItem[] | null;
}) {
  const minutes = chapter("practice")!.minutes;
  if (offerPractice) return <PracticeOffer again={offerPractice === "again" && !!practiceRfp} minutes={minutes} />;
  if (!started.welcomed) {
    // D-173: the welcome offers the two tours everyone starts with; the guide holds the rest.
    const chapters = chaptersFor(who.role).filter(walksSample).slice(0, 2).flatMap((c) => {
      const href = chapterStart(c.key, sample);
      return href ? [{ key: c.key, title: c.title, minutes: c.minutes, href }] : [];
    });
    if (retired) return chapters[0] ? <TourOffer {...chapters[0]} /> : null;
    const extra = who.role === "viewer" ? { label: "See how bids are going in Insights", href: "/insights" } : undefined;
    const practice = who.role === "viewer" ? undefined : { href: practiceRfp ? chapterStart("practice", practiceRfp) : null, minutes };
    return <Welcome name={firstName(who.name)} line={ROLE_LINE[who.role]} chapters={chapters} practice={practice} extra={extra} />;
  }
  const at = parseTour(started.tourAt);
  const c = at ? chapter(at.chapter as ChapterKey)! : null;
  const href = at ? tourResume({ role: who.role, tourAt: started.tourAt, done: started.chaptersDone, sampleRfp: sample }) : null;
  const items = checklist && !started.checklistHidden ? checklist : null;
  return (
    <>
      {at && c && href && <TourResume href={href} where={`${c.title}, ${at.step + 1} of ${c.steps.length}`} />}
      {items && <GettingStartedCard items={items} />}
    </>
  );
}

export default async function TodayPage({ searchParams }: PageProps<"/today">) {
  await showViewerTimes();
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const view: TodayView = TODAY_VIEWS.includes(one(query.view) as TodayView) ? (one(query.view) as TodayView) : "needs";
  const wanted = one(query.act) ?? null;
  const facet = view === "done" ? null : (one(query.rfp) ?? null);

  const db = getDb();
  const signed = await shownMe();
  const started = onboardingFor(db, signed.actorId);
  const sample = tourSampleRfp(db);
  // ⌘K "Take the tour" lands here: the named chapter, else wherever the person left off (D-131).
  const canPractice = signed.role !== "viewer";
  const practiceRfp = canPractice ? activePractice(db, signed.actorId) : null;
  // D-132: practice needs its own RFP, made only when the person asks; ⌘K lands here to offer it.
  let offerPractice: "start" | "again" | null = one(query.practice) === "new" && canPractice ? "again" : null;
  if (one(query.tour) === "start") {
    const named = chapter(one(query.chapter) ?? "");
    if (named?.key === "practice") {
      if (practiceRfp) redirect(chapterStart("practice", practiceRfp)!);
      offerPractice = canPractice ? "start" : null;
    } else {
      // D-173: the guide and the help can open one step of a chapter.
      const step = Number(one(query.step) ?? 0);
      const to = named ? (stepStart(named.key, Number.isInteger(step) ? step : 0, sample) ?? chapterStart(named.key, sample)) : tourResume({ role: signed.role, tourAt: started.tourAt, done: started.chaptersDone, sampleRfp: sample });
      redirect(to ?? "/today");
    }
  }
  const now = new Date();
  // Signet Lite: the RFPs the person writes, one next step each. Any query (a view, an act, the tour) opens the full list.
  if ((await myRfpViewChoice()) === "lite" && !Object.keys(query).length) {
    return <LiteTodayView name={firstName(signed.name)} today={liteToday(db, signInOn() ? [signed.personId, signed.actorId] : null, await myActs(), now)} />;
  }
  const actor = signed.name;
  // One RFP at a time, the library's upkeep on its own, or the person's own.
  const done = doneToday(db, signed.actorId, now);
  const { allNeeds, pool, mineCount, counts, list } = todayQueue(await myActs(), done, view, facet);
  const rfpRows = db.select().from(rfp_opportunities).all();
  const shortNames = new Map(rfpRows.map((r) => [r.rfp_id, rfpShortName(r)] as const));
  // A chip never shows a clipped name. With no number to go by, the buyer's name is enough when it's their only RFP.
  const issuers = Map.groupBy(rfpRows, (r) => r.issuer_name.trim());
  const chipName = (id: string) => {
    const short = shortNames.get(id);
    const rfp = rfpRows.find((r) => r.rfp_id === id);
    return short?.endsWith("…") && rfp && issuers.get(rfp.issuer_name.trim())?.length === 1 ? rfp.issuer_name.trim() : short;
  };
  const facets = [...Map.groupBy(pool, facetKey).entries()].map(([key, xs]) => ({
    key,
    label: key === "library" ? "Library" : (chipName(key) ?? xs[0].rfpName ?? "RFP"),
    count: xs.length,
  }));
  // "Mine": what the person leads, owns or keeps. Only worth a chip when it narrows the list.
  const showMine = signInOn() && mineCount > 0 && mineCount < pool.length;

  const found = list.findIndex((a) => a.id === wanted);
  const selectedIndex = Math.max(0, found);
  const selected = list[selectedIndex] ?? null;
  const hrefs = list.map((a) => todayHref(view, a.id, facet));
  // After an act is recorded, selection moves to the next item (or the previous one at the end).
  const nextId = list[selectedIndex + 1]?.id ?? list[selectedIndex - 1]?.id ?? null;
  const nextHref = todayHref(view, nextId, facet);

  // Rule 6: the counts are in the tabs and the rail badge; the date is the one fact here.
  const dateLine = now.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: shownZone() });
  const n = (t: typeof content_items | typeof people | typeof rfp_opportunities) => db.select({ n: count() }).from(t).get()?.n ?? 0;
  const [entries, peopleCount, rfpCount] = [n(content_items), n(people), shortNames.size];
  const setup: SetupStep[] = [
    { key: "library", label: "Bring in the answer library", detail: entries ? `${entries.toLocaleString("en-US")} entries` : "Upload from Word", done: entries > 0, href: "/content" },
    { key: "people", label: "Add experts and their backups", detail: peopleCount ? `${peopleCount} people` : "Expert list", done: peopleCount > 0, href: "/people" },
    { key: "rfp", label: "Bring in the first RFP", detail: rfpCount ? `${rfpCount} RFPs` : "Add one or forward the email", done: rfpCount > 0, href: "/rfps" },
  ];
  const setupLeft = signed.role === "super_admin" && setup.some((x) => !x.done);
  const checklist = gettingStarted(db, signed, started, { signIn: signInOn(), practiceHref: practiceRfp ? chapterStart("practice", practiceRfp) : null });
  // Below a 48rem pane the list and the open act stack; an act picked from the list takes the screen.
  const picked = found >= 0;

  const selectedAct = view !== "done" ? (selected as Act | null) : null;
  const selectedDone = view === "done" ? (selected as DoneAct | null) : null;

  return (
    <Workbench
      narrow={picked ? "detail" : "list"}
      wide
      listLabel="Acts"
      listClassName="bg-surface-subtle"
      detailLabel={selected?.title ?? "Nothing selected"}
      list={
        <>
          <QueueHead dateLine={dateLine} view={view} counts={counts} facets={facets} facet={facet} mine={showMine ? mineCount : null} />
          <div data-queue className="min-h-0 flex-1 overflow-y-auto">
            {view === "needs" && signed.role === "super_admin" && <SetupCard steps={setup} />}
            {/* The invitation is the queue's first row while it stands, not below the fold. */}
            {view === "needs" && <GettingStarted me={signed} started={started} sample={sample} practiceRfp={practiceRfp} offerPractice={offerPractice} checklist={setupLeft ? null : checklist} retired={!started.welcomed && welcomeRetired(db, signed.actorId, started)} />}
            {list.length === 0 ? (
              <Empty view={view} nextDue={nextDueDate(db, now)} />
            ) : view === "done" ? (
              <DoneQueue done={done} selectedId={selected?.id ?? null} picked={picked} />
            ) : (
              <ActQueue acts={list as Act[]} view={view} selectedId={selected?.id ?? null} facet={facet} picked={picked} />
            )}
            {view !== "done" && <OrderRule />}
          </div>
          {/* Under the scroller, so no act moves: the first act sits where it did. */}
          {askOn() && <AskFoot />}
        </>
      }
      after={
        <TodayKeys
          hrefs={hrefs}
          selectedIndex={selectedIndex}
          openHref={selectedAct?.href ?? selectedDone?.href ?? null}
          views={[todayHref("needs", null, facet), todayHref("waiting", null, facet), todayHref("done")]}
        />
      }
    >
      {picked && (
        <TextLink href={todayHref(view, null, facet)} scroll={false} replace className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-4 text-table @3xl/bench:hidden">
          <ChevronLeft aria-hidden className="size-4" />
          All acts
        </TextLink>
      )}
      {selectedAct ? (
        <ActSettle key={selectedAct.id}>
          {/* D-100: a record here moves on at once and waits for Undo; each form names what it recorded. */}
          <AfterAct href={nextHref} actId={selectedAct.id} object={selectedAct.rfpName ?? (selectedAct.objectLabel.split(" · ")[0] || undefined)}>
            <ActDetail act={selectedAct} now={now} actor={actor} actorId={signed.actorId} personId={signed.personId} nextHref={nextHref} canAddPeople={await seesSuperAdminEdits()} viewer={await myViewer()} acts={await myActs()} />
          </AfterAct>
        </ActSettle>
      ) : selectedDone ? (
        <DoneDetail done={selectedDone} actor={actor} />
      ) : (
        <NothingOpen view={view} needs={allNeeds.length} first={view === "needs" && list.length > 0 ? todayHref(view, list[0].id, facet) : null} />
      )}
    </Workbench>
  );
}
