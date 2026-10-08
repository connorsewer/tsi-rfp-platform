
import { Spinner } from "@/components/ui/spinner";
import { isChecking } from "@/lib/draft/check-answer";
import { weekdayMonthDay } from "@/lib/format/date";
import { usd } from "@/lib/format/money";
import Link from "next/link";
import { label } from "@/components/rfp/labels";
import { AutoRefresh } from "@/components/extract/auto-refresh";
import { Settle } from "@/components/write/settle";
import { encodeFlag } from "@/components/tsi/governance-map";
import {
  ActionBar,
  ActsProvider,
  DraftThisAnswer,
  EditableBody,
  type OverriddenFlag,
} from "@/components/write/answer-acts";
import { AnswerBody } from "@/components/write/answer-body";
import { flagPhrase, stripMarkers, unbackedSentences } from "@/components/write/citations";
import { AnswerList } from "@/components/write/answer-list";
import { type OwnerPerson } from "@/components/write/owner-sheet";
import { ListActs } from "@/components/write/list-acts";
import { WriteSplit } from "@/components/write/write-split";
import { cleanAnswerIds } from "@/lib/write/clean-approve";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { ExpertLine } from "@/components/write/expert-line";
import { RedraftButton } from "@/components/write/redraft-button";
import { RevisedLine, ReviseButton, RevisionNotes, type NoteLine } from "@/components/write/revise-answer";
import { kindsPhrase, revisedFrom, revisionNotes } from "@/lib/draft/revise";
import { ExpertThread, type AnswerReview, type ExpertAsk } from "@/components/write/expert-thread";
import { ContractLine } from "@/components/write/contract-line";
import { SameQuestionLine } from "@/components/write/same-question-line";
import { SUMMARY_MIN_ANSWERS, answeredElsewhere, summaryKind } from "@/lib/draft/summary";
import { maybeLinkReworded, sameQuestionNote } from "@/lib/write/reworded";
import { gateway } from "@/lib/ai-gateway/index";
import { VersionSelect } from "@/components/write/version-select";
import {
  Checks,
  Claims,
  Confidence,
  DecisionBanner,
  Gaps,
} from "@/components/write/answer-sections";
import { getDb } from "@/lib/domain/db";
import { hasReadFiles } from "@/lib/extract/run";
import { addendumMentionsFor } from "@/lib/ingest/addendum-impact";
import { buyerQuestionsFor } from "@/lib/rfp/buyer-questions";
import { AskBuyer } from "@/components/write/ask-buyer";
import { askBuyerAction } from "../qa/actions";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import {
  estimatedDraftCostUsd,
  expertLine,
  latestDraftingJob,
  requirementsNeedingDraft,
} from "@/lib/draft/batch";
import { asksWaiting } from "@/lib/draft/autopilot";
import { draftDeclines } from "@/lib/draft/draft";
import { isJobLive } from "@/lib/extract/jobs";
import { ownedDomains, routeToOwner } from "@/lib/review/sme";
import { reviewRanks } from "@/lib/review/triage";
import { isOverdue, smeView } from "@/lib/review/sme-view";
import { answerReviewsFor } from "@/lib/review/review-links";
import { rfpLob } from "@/lib/people/directory";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { ANSWER_FILTERS, answerDetail, answerRows, filterOf, landingRow, matchesFilter, nextOpenRow, sentBackNote, type AnswerFilter } from "@/lib/write/answers";
import { lastTime, reusedFrom } from "@/lib/write/last-time";
import { questionCover } from "@/lib/write/owners";
import { VERDICT_WORDS } from "@/lib/library/expert-verdict-words";
import { sourceChanges } from "@/lib/library/source-changes";
import { contractTermFor } from "@/lib/write/contract-positions";
import { setPersonAway } from "@/app/today/directory-actions";
import { applyDraftingNotesAction, approveCleanAnswersAction, checkConsistencyAction, copySameAnswerAction, saveDraftingNotes, draftOneAnswer, draftRemainingAnswers, reviseAnswer, startFromLastTimeAction, stopDraftingRun, undoRevision, unlinkSameQuestionAction } from "./actions";
import { assignQuestionOwner } from "./owner-actions";
import { runGovernanceChecks } from "./governance-actions";
import { checkedVersions } from "@/lib/governance/run";
import { createReviewLink } from "./review-link-actions";
import {
  approveAnswer,
  approveQuestionDispatch,
  draftQuestion,
  restoreAnswer,
  saveEdit,
  sendAnswerBack,
  writeAnswer,
} from "../review/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { DraftingNotes } from "@/components/write/drafting-notes";
import { NOTES_CHARS, notesPlan } from "@/lib/draft/notes";
import { consistencyPlan } from "@/lib/draft/consistency";
import { pendingFor } from "@/lib/changes/proposed";

const EMPTY_FILTER: Record<AnswerFilter, string> = {
  all: "No questions yet",
  mine: "Nothing waiting on you",
  todraft: "Every question has a draft",
  review: "Nothing waiting for approval",
  flagged: "No flagged answers",
  approved: "No approved answers yet",
};

export const metadata = { title: "Answers · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/write-answers.md. Draft, check, edit and approve each answer on one
 * screen: the list, the answer in reading width, and the evidence panel beside it.
 */
export default async function WriteAnswersPage({
  params,
  searchParams,
}: PageProps<"/rfps/[rfp_id]/drafting">) {
  await showViewerTimes();
  const signed = await signedIn();
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  // Audit A5-12: Review › To approve renders this page at its own path, opening on the answers waiting for approval.
  const approveView = query.view === "approve";
  const basePath = `/rfps/${rfp_id}/${approveView ? "review/approve" : "drafting"}`;
  const defaultFilter: AnswerFilter = approveView ? "review" : "all";

  const rows = answerRows(db, rfp_id, [signed.personId, signed.actorId], reviewRanks(db, rfp_id));
  if (rows.length === 0) {
    // Audit RF-16: the link goes where the next step is. Questions come from Requirements, read from the package's files (D-151).
    const attested = hasReadFiles(db, rfp_id);
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <p className="text-reading font-semibold">No questions yet</p>
        <p className="mt-1 text-table text-muted-foreground">
          Extraction fills this list with every requirement it reads as a
          question.
        </p>
        <Link
          href={attested ? `/rfps/${rfp_id}/requirements` : `/rfps/${rfp_id}/package`}
          className="mt-3 inline-block text-table text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs"
        >
          {attested ? "Open Requirements" : "Add the package files to extract questions"}
        </Link>
      </div>
    );
  }

  const filter = (ANSWER_FILTERS as readonly string[]).includes(query.filter ?? "") ? (query.filter as AnswerFilter) : defaultFilter;
  const selectedId = rows.find((r) => r.requirement_id === query.requirement)?.requirement_id ?? landingRow(rows, filter, query.q)!.requirement_id;
  // Audit 2 RF-07: a filter with nothing in it says so instead of showing an answer from outside it.
  const emptyFilter = filter !== "all" && !query.requirement && !rows.some((r) => matchesFilter(r, filter, query.q));
  const toDraft = rows.filter((r) => filterOf(r) === "todraft").length;
  // Audit W-09: approving moves on to the next answer in the filter that still needs a read.
  const next = nextOpenRow(rows, selectedId, filter, query.q);
  const nextHref = next
    ? `${basePath}?${new URLSearchParams({ requirement: next.requirement_id, ...(filter !== defaultFilter ? { filter } : {}), ...(query.q ? { q: query.q } : {}) })}`
    : null;
  const detail = answerDetail(db, rfp_id, selectedId, query.version)!;
  const item = detail.item;
  // Audit W-14: read once, used by Checks and Claims.
  const checked = item ? checkedVersions(db, [item.response_item_id]).has(item.response_item_id) : false;

  // W-04: the queue a run drafts, and the questions the library already couldn't answer.
  const remaining = requirementsNeedingDraft(db, rfp_id).length;
  const clean = cleanAnswerIds(db, rfp_id).length;
  const declines = draftDeclines(db, rfp_id);
  const declined = declines.size;
  const perDraft = await estimatedDraftCostUsd(db, rfp_id);
  const draftingNotes = notesPlan(db, rfp_id);
  const consistency = consistencyPlan(db, rfp_id);
  const job = latestDraftingJob(db, rfp_id);
  const drafting = isJobLive(job);
  // Audit D-03: checks after a draft, an edit or Run checks go on in the background; re-read until they land.
  const checkingNow = item ? isChecking(db, item.response_item_id) : false;
  const domains = ownedDomains(db);
  const lob = rfpLob(db, rfp_id);
  // Audit W-13: the sheet says who a question goes to before it is drafted.
  const askTo: Record<string, string> = {};
  for (const d of domains) {
    const to = routeToOwner(db, d, { lob });
    if (to.person_id) askTo[d] = to.name;
  }
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const me = signed.name;
  // The actor can take questions themself; that is what the Mine filter matches.
  const owners: OwnerPerson[] = [{ id: signed.actorId, name: `${me} (you)`, department: null }, ...roster];
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));
  const unassigned = rows.filter((row) => !row.owner_id).length;

  // AI plan 3.1: expert questions first drafts wrote where the library covers a question only in part.
  const waiting = drafting ? 0 : asksWaiting(db, job);
  const tail = `${declined ? ` · ${declined} the library couldn't answer` : ""}${waiting ? ` · ${expertLine(waiting)}` : ""}`;
  const remainingHint =
    drafting && job
      ? `${(job.payload as { autopilot?: boolean }).autopilot ? "First drafts, started when the plan was approved: " : ""}${job.progress_message ?? "Starting"} (${Math.round(job.progress * 100)}%)`
      : remaining === 0
        ? `Every question the library can answer has a draft${tail}`
        : `${remaining} without a draft${perDraft ? ` · about ${usd(perDraft * remaining)} for all` : ""}${tail}`;

  const last = lastTime(db, rfp_id);
  const reused = item ? reusedFrom(db, item.response_item_id) : null;

  const r = detail.requirement;
  // D-029: library text this answer cites changed after it was written or approved.
  const changed = item ? sourceChanges(db, { rfp_id }).find((c) => c.response_item_id === item.response_item_id) : undefined;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const cover = questionCover(db, { rfp_id, category: r.category, requirement_text: r.text }, now);
  const day = (iso: string | null) => (iso ? weekdayMonthDay(iso) : "");
  // Audit W-05: a question drafting already declined says so, with the saved reason.
  const decline = item ? undefined : declines.get(r.requirement_id);
  const declinedLine = decline
    ? `${decline.reason_code === "no_relevant_source" ? "Drafting found no library entry that matches this question, so nothing was written." : `The drafter read the closest library entries and stopped: “${decline.reason.replace(/[.\s]+$/, "")}.”`} Last tried ${day(decline.at)}.`
    : null;
  const sentBack = item?.status === "needs_source" ? sentBackNote(db, item.response_item_id) : null;
  // D-115: what asks the latest version to change, and whether it is itself a revision.
  const isLatest = !!item && item.version === detail.latestVersion;
  const asksForChange: NoteLine[] = (isLatest ? revisionNotes(db, r.requirement_id) : []).map((n) => ({
    key: n.id,
    who:
      n.kind === "sent_back"
        ? `Sent back by ${actorName(n.by ?? "", rosterNames)}`
        : n.kind === "expert_reply"
          ? `${n.by ? actorName(n.by, rosterNames) : "The expert"} replied`
          : n.kind === "buyer_answer"
            ? "The buyer answered"
            : null,
    quote: n.quote ?? "",
  }));
  const revision = item && isLatest ? revisedFrom(db, item.response_item_id) : null;
  // Audit W-08: the expert questions on this question, and what came back.
  const asks: ExpertAsk[] = smeView(db, rfp_id)
    .filter((q) => q.requirement_id === r.requirement_id && q.status !== "withdrawn")
    .map((q) => {
      const overdue = isOverdue(q, now);
      const state = q.answer
        ? `answered ${day(q.answer.at)}`
        : overdue
          ? `overdue${q.due_at ? ` since ${day(q.due_at)}` : ""}`
          : q.status === "pending_dispatch_approval" || q.status === "draft"
            ? "drafted, not sent yet"
            : `waiting${q.due_at ? `, due ${day(q.due_at)}` : ""}`;
      return { id: q.id, person: q.person?.name ?? null, state, overdue, answer: q.answer?.text ?? null, note: q.answer?.note ?? null, href: `/rfps/${rfp_id}/review?q=${q.id}` };
    });
  // A review link's verdict belongs under the question too, so a send-back isn't only in Reviewer packets.
  const reviews: AnswerReview[] = answerReviewsFor(db, r.requirement_id, now).map(({ request: q, reviewer }) => ({
    id: q.review_id,
    person: reviewer,
    state: q.status === "completed" && q.action ? `${VERDICT_WORDS[q.action as keyof typeof VERDICT_WORDS] ?? "Answered"}, ${day(q.completed_at)}` : `link open until ${day(q.expires_at)}`,
    attention: q.status === "completed" && q.action !== "approve_accurate" && q.action !== "approve_with_conditions",
    reason: q.reason,
    conditions: q.conditions,
    older: item && q.version != null && q.version < item.version ? `version ${q.version}` : null,
    href: `/rfps/${rfp_id}/review?view=packets`,
  }));
  const addendumNotes = addendumMentionsFor(db, rfp_id, r.requirement_id);
  // D-102: what TSI asked the buyer about this question, and what came back.
  const buyerQs = buyerQuestionsFor(db, rfp_id, r.requirement_id);
  const questionsDue = db.select({ d: rfp_opportunities.questions_deadline }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.d ?? null;
  const canAskBuyer = !questionsDue || new Date(questionsDue).getTime() > now.getTime();
  const qaHref = `/rfps/${rfp_id}/qa`;
  const term = contractTermFor(db, rfp_id, r.requirement_id);
  // D-124: reworded repeats are found in the background; the note reads what was found.
  maybeLinkReworded(db, gateway, rfp_id);
  const same = sameQuestionNote(db, rfp_id, r.requirement_id);
  const labelOf = new Map(rows.map((row) => [row.requirement_id, row.label] as const));
  const sameHref = (id: string) => `${basePath}?requirement=${id}${filter !== defaultFilter ? `&filter=${filter}` : ""}`;
  // Audit W-12: the notes about this question, shown whole when there's one and folded when there are more.
  const approvedNow = item?.status === "approved" || item?.status === "final";
  // D-127: an executive summary or cover letter is drafted from the rest of the bid.
  const summaryAsk = summaryKind({ requirement_text: r.text, source_label: r.label });
  const summary = summaryAsk ? { kind: summaryAsk, answers: answeredElsewhere(db, rfp_id, r.requirement_id) } : null;
  const notes: Array<{ key: string; kind: string; urgent: boolean; node: React.ReactNode }> = [
    ...(changed?.kind === "retired"
      ? [
          {
            key: "changed",
            kind: "a cited entry was retired",
            urgent: true,
            node: (
              <p key="changed" className="mt-1 text-table text-pretty text-gov-unverified">
                {changed.retired === 1 ? "A library entry this cites has" : `${changed.retired} library entries this cites have`} been archived or replaced since it was written, including {changed.title.replace(/[.\s]+$/, "")}. Redraft it from current sources before it goes out.
              </p>
            ),
          },
        ]
      : changed?.kind === "text"
        ? [
            {
              key: "changed",
              kind: "a cited entry changed",
              urgent: true,
              node: (
                <p key="changed" className="mt-1 text-table text-pretty text-gov-unverified">
                  The library text this cites changed after it was {approvedNow ? "approved" : "written"}: {changed.title.replace(/[.\s]+$/, "")}, version {changed.version}
                  {changed.changed_by ? ` by ${changed.changed_by}` : ""}.{" "}
                  {approvedNow ? "If it still holds, send it back and approve it again; if not, redraft it." : "Read it against the new version before you approve it."}
                </p>
              ),
            },
          ]
        : []),
    ...addendumNotes.map((n) => ({
      key: `addendum-${n.name}`,
      kind: `${n.name} mentions it`,
      urgent: false,
      node: (
        <p key={`addendum-${n.name}`} className="mt-1 text-table text-pretty text-muted-foreground">
          <Link href={`/rfps/${rfp_id}/package`} className="font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
            {n.name}
          </Link>{" "}
          mentions this question and nobody has checked it yet: &ldquo;{n.excerpt}&rdquo;
        </p>
      ),
    })),
    ...buyerQs.map((q) => ({
      key: `buyer-${q.buyer_question_id}`,
      kind: q.status === "answered" ? "the buyer answered" : q.status === "sent" ? "asked the buyer" : "a question for the buyer",
      urgent: false,
      node: (
        <p key={`buyer-${q.buyer_question_id}`} className="mt-1 text-table text-pretty text-muted-foreground">
          {q.status === "answered" ? (
            <>
              <Link href={qaHref} className="font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
                The buyer answered
              </Link>
              {q.source_name ? ` in ${q.source_name}` : ""}: <span className="text-foreground">&ldquo;{q.answer_text}&rdquo;</span>
            </>
          ) : (
            <>
              <Link href={qaHref} className="font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
                {q.status === "sent" ? `Asked the buyer${q.sent_at ? ` ${day(q.sent_at)}` : ""}` : "A question for the buyer, not sent yet"}
              </Link>
              : &ldquo;{q.question_text}&rdquo;
            </>
          )}
        </p>
      ),
    })),
    // D-141: a restricted library entry may be cited; the reviewer is always told which and why.
    ...(item?.restricted.length
      ? [
          {
            key: "restricted",
            kind: item.restricted.length === 1 ? "cites a restricted entry" : `cites ${item.restricted.length} restricted entries`,
            urgent: true,
            node: (
              <p key="restricted" className="mt-1 text-table text-pretty text-gov-unverified">
                Cites {item.restricted.length === 1 ? "a restricted library entry" : "restricted library entries"}:{" "}
                {item.restricted.map((x, i) => (
                  <span key={x.id}>
                    {i > 0 && (i === item.restricted.length - 1 ? " and " : ", ")}
                    <Link href={`/content/${x.id}`} className="font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring">
                      {x.title.replace(/[.\s]+$/, "")}
                    </Link>{" "}
                    ({x.words})
                  </span>
                ))}
                . Check it belongs in this bid, and that anyone named agreed to be, before it goes out.
              </p>
            ),
          },
        ]
      : []),
    ...(same
      ? [
          {
            key: "same",
            kind: same.primary_id ? `the same question as ${labelOf.get(same.primary_id) ?? "another"}` : "asked again in other words",
            urgent: same.drift || same.behind,
            node: (
              <SameQuestionLine
                key="same"
                rfpId={rfp_id}
                requirementId={r.requirement_id}
                others={same.others.map((id) => ({ id, label: labelOf.get(id) ?? "another question", href: sameHref(id) }))}
                from={same.primary_id ? (labelOf.get(same.primary_id) ?? "the first") : null}
                canUse={!!same.source && (!item || same.behind || same.drift)}
                drift={same.drift}
                behind={same.behind}
                open={detail.latestVersion ?? undefined}
                copy={copySameAnswerAction}
                unlink={unlinkSameQuestionAction}
              />
            ),
          },
        ]
      : []),
    ...(summary
      ? [
          {
            key: "summary",
            kind: summary.kind === "cover_letter" ? "a cover letter" : "an executive summary",
            urgent: false,
            node: (
              <p key="summary" className="mt-1 text-table text-pretty text-muted-foreground">
                {summary.answers >= SUMMARY_MIN_ANSWERS
                  ? `Drafted from the ${summary.answers} other answers on this RFP, citing the library entries they cite. Redraft it when they change.`
                  : `Drafted from the other answers on this RFP once ${SUMMARY_MIN_ANSWERS} of them have a draft.`}
              </p>
            ),
          },
        ]
      : []),
    ...(term?.last ? [{ key: "contract", kind: "a contract term answered before", urgent: false, node: <ContractLine key="contract" term={term} /> }] : []),
  ];
  const meta = [
    r.label,
    label(r.response_type),
    r.category ? label(r.category) : null,
    r.mandatory_level !== "unknown" ? label(r.mandatory_level) : null,
    r.answer_slot
      ? `Fills ${r.answer_slot.sheet}, cell ${r.answer_slot.cell}`
      : null,
    r.character_limit
      ? `${r.character_limit.toLocaleString()} character limit`
      : null,
    reused ? `From the ${reused.year} submission` : null,
  ].filter(Boolean) as string[];

  const overrides: OverriddenFlag[] = (item?.flags ?? [])
    .filter(
      (f): f is typeof f & { verdict: "blocked" | "red" } =>
        f.verdict === "blocked" || f.verdict === "red",
    )
    .map((f) => ({
      claim_text: stripMarkers(f.claim_text),
      verdict: f.verdict,
      label: encodeFlag(f).label,
    }));

  return (
    <div data-page-bleed className="@container h-full min-h-0">
      <AutoRefresh active={drafting || checkingNow || draftingNotes.running || consistency.running} />
      <WriteSplit
        current={selectedId}
        list={
          <AnswerList
          rows={rows}
          selectedId={selectedId}
          basePath={basePath}
          header={
            <div className="flex flex-col gap-1.5">
            <ListActs
              key="acts"
              rfpId={rfp_id}
              actorId={signed.actorId}
              status={`${remainingHint} · ${unassigned === 0 ? "every question has an owner" : `${rows.length - unassigned} of ${rows.length} with an owner`}`}
              remaining={remaining}
              cost={perDraft ? `about ${usd(perDraft * remaining)}` : null}
              running={drafting}
              draftAll={draftRemainingAnswers}
              stop={stopDraftingRun}
              lastTime={last && last.ready > 0 ? { year: last.bid.year, ready: last.ready } : null}
              startFromLastTime={startFromLastTimeAction}
              clean={clean}
              approveClean={approveCleanAnswersAction}
            />
            <DraftingNotes
              rfpId={rfp_id}
              view={{ notes: draftingNotes.notes, targets: draftingNotes.targets.length, approved: draftingNotes.approved, waiting: pendingFor(db, rfp_id).length, running: draftingNotes.running, consistency }}
              costEach={perDraft || null}
              maxChars={NOTES_CHARS}
              save={saveDraftingNotes}
              apply={applyDraftingNotesAction}
              checkConsistency={checkConsistencyAction}
            />
            </div>
          }
        />
        }
      >
        {emptyFilter ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center px-6 py-16 text-center">
            <p className="text-reading font-semibold">{EMPTY_FILTER[filter]}</p>
            {toDraft > 0 && filter !== "todraft" ? (
              <p className="mt-1 text-table text-muted-foreground">
                {toDraft === 1 ? "1 question still needs" : `${toDraft} questions still need`} a draft.{" "}
                <Link href={`${basePath}?filter=todraft`} className="text-link underline underline-offset-2 outline-none focus-visible:focus-ring rounded-xs">
                  Show them
                </Link>
              </p>
            ) : null}
          </div>
        ) : (
        <ActsProvider key={item?.response_item_id ?? selectedId} text={item?.response_text ?? ""} domain={cover?.domain ?? null}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1 overflow-y-auto">
              <article
                id="answer"
                tabIndex={-1}
                aria-labelledby="question"
                className="mx-auto flex max-w-[760px] flex-col gap-6 px-4 pt-5 pb-10 outline-none @2xl:px-8"
              >
                <header className="flex flex-col gap-1.5">
                  <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-table text-muted-foreground">
                    {meta.map((m, i) => (
                      <span
                        key={i}
                        className={
                          i === 0 ? "text-foreground tabular-nums" : undefined
                        }
                      >
                        {m}
                      </span>
                    ))}
                  </p>
                  {/* The RFP header owns the page's h1 (audit IX-33). */}
                  <h2 id="question" className="text-title-sm font-semibold text-pretty">
                    {r.text}
                  </h2>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1 text-table">
                    <div className="flex items-baseline gap-2">
                      <span className="shrink-0 text-muted-foreground">Owner</span>
                      <OwnerPicker
                        key={r.requirement_id}
                        ownerName={
                          r.owner_id
                            ? r.owner_id === signed.actorId
                              ? `${me} (you)`
                              : actorName(r.owner_id, rosterNames)
                            : null
                        }
                        people={owners}
                        assign={assignQuestionOwner.bind(null, rfp_id, r.requirement_id)}
                      />
                    </div>
                    {cover && <ExpertLine key={`expert-${r.requirement_id}`} inline cover={cover} today={today} setAway={setPersonAway} />}
                    {canAskBuyer && (
                      <AskBuyer key={`buyer-${r.requirement_id}`} rfpId={rfp_id} requirementId={r.requirement_id} label={r.label} due={questionsDue ? weekdayMonthDay(questionsDue) : null} ask={askBuyerAction} />
                    )}
                  </div>
                  <ExpertThread asks={asks} reviews={reviews} hasDraft={!!item} />
                  {notes.length === 1 && notes[0].node}
                  {notes.length > 1 && (
                    // Audit W-12: the lines that used to push the answer down, folded into one.
                    <details className="group mt-1 text-table" open={notes.some((n) => n.urgent) && notes.length <= 2}>
                      <summary
                        className={`w-fit cursor-default list-none rounded-xs hover:underline focus-visible:focus-ring [&::-webkit-details-marker]:hidden ${notes.some((n) => n.urgent) ? "text-gov-unverified" : "text-muted-foreground"}`}
                      >
                        {notes.length} things to know: {notes.map((n) => n.kind).join(", ")}
                        <span aria-hidden className="ml-1 inline-block transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90">
                          ›
                        </span>
                      </summary>
                      <div className="flex flex-col">{notes.map((n) => n.node)}</div>
                    </details>
                  )}
                </header>

                {!item ? (
                  <DraftThisAnswer
                    rfpId={rfp_id}
                    requirementId={r.requirement_id}
                    costLine={
                      perDraft ? `About ${usd(perDraft)} for this draft.` : null
                    }
                    run={draftOneAnswer}
                    domains={domains}
                    askTo={askTo}
                    declined={declinedLine}
                    askExpert={draftQuestion.bind(null, rfp_id)}
                    linkQuestion={approveQuestionDispatch.bind(null, rfp_id)}
                    write={writeAnswer.bind(null, rfp_id)}
                    characterLimit={r.character_limit}
                  />
                ) : (
                  <>
                    {detail.approval &&
                      (item.status === "approved" ||
                        item.status === "final") && (
                        <Settle at={detail.approval.at}>
                          <DecisionBanner
                            approval={detail.approval}
                            version={item.version}
                            flags={item.flags}
                            nextVersion={
                              (detail.latestVersion ?? item.version) + 1
                            }
                          />
                        </Settle>
                      )}

                    {asksForChange.length > 0 ? (
                      <RevisionNotes rfpId={rfp_id} requirementId={r.requirement_id} notes={asksForChange} cost={perDraft ? `about ${usd(perDraft)}` : null} revise={reviseAnswer} />
                    ) : sentBack && (
                      <p className="-mb-3 text-table text-pretty text-attention">
                        Sent back by {actorName(sentBack.actor_id, rosterNames)} on {day(sentBack.at)}
                        {sentBack.reason ? `: “${sentBack.reason.replace(/[.\s]+$/, "")}.”` : "."} Edit it or redraft it, and it comes back for review.
                      </p>
                    )}
                    <section
                      aria-label={`Answer, version ${item.version}`}
                      className="rounded-md border border-border bg-surface px-6 pt-4 pb-6"
                    >
                      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-table text-muted-foreground">
                        <span className="tabular-nums">
                          Version {item.version} ·{" "}
                          {item.response_text.length.toLocaleString()}{" "}
                          characters
                          {r.character_limit &&
                          item.response_text.length > r.character_limit
                            ? " (over the limit)"
                            : ""}
                          {item.edited_by
                            ? ` · ${item.restored_from ? `restored from version ${item.restored_from}` : item.version === 1 && !item.ai_run_id ? "written" : "edited"} by ${actorName(item.edited_by)}`
                            : ""}
                        </span>
                        {item.version !== detail.latestVersion && (
                          <span className="text-activity">
                            Not the latest version
                          </span>
                        )}
                        <span className="flex-1" />
                        {/* Audit 6 P7: the answer's own acts read as one quiet toolbar; blue is kept for links that go somewhere. */}
                        <span role="group" aria-label="Answer actions" className="flex flex-wrap items-center gap-x-3 gap-y-1 [&_.text-link]:text-muted-foreground [&_.text-link:hover]:text-foreground">
                        {revision && <RevisedLine rfpId={rfp_id} responseItemId={item.response_item_id} fromVersion={revision.from_version} what={kindsPhrase(revision.kinds)} undo={undoRevision} />}
                        {isLatest && asksForChange.length === 0 && <ReviseButton rfpId={rfp_id} requirementId={r.requirement_id} cost={perDraft ? `about ${usd(perDraft)}` : null} revise={reviseAnswer} />}
                        {item.version === detail.latestVersion && (
                          <RedraftButton rfpId={rfp_id} requirementId={r.requirement_id} cost={perDraft ? `about ${usd(perDraft)}` : null} run={draftOneAnswer} />
                        )}
                        <a
                          href={`/rfps/${rfp_id}/export/word?requirement=${r.requirement_id}`}
                          download
                          className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring"
                        >
                          Word copy
                        </a>
                        <VersionSelect
                          basePath={basePath}
                          requirementId={r.requirement_id}
                          versions={detail.versions}
                          current={item.version}
                        />
                        </span>
                      </div>
                      {detail.sourceSet === null && item.ai_run_id && (
                        <p className="mb-3 text-meta text-tertiary">
                          The sources the draft saw weren&rsquo;t recorded for this version, so citations
                          show as &ldquo;source&rdquo;.
                        </p>
                      )}
                      <EditableBody characterLimit={r.character_limit} sourceSet={detail.sourceSet}>
                        <AnswerBody
                          text={item.response_text}
                          responseItemId={item.response_item_id}
                          sourceSet={detail.sourceSet}
                          passages={detail.passages}
                          flagged={[
                            ...item.flags
                              .filter(
                                (f) =>
                                  f.verdict === "blocked" || f.verdict === "red",
                              )
                              .map((f) => ({
                                phrase: flagPhrase(f),
                                tone:
                                  f.verdict === "blocked"
                                    ? ("blocked" as const)
                                    : ("contradicts" as const),
                                detail: f.detail,
                              })),
                            // AI plan phase 1: sentences no source backs, so the reviewer reads those first.
                            ...unbackedSentences(item.flags).map((f) => ({
                              phrase: f.phrase,
                              tone: "unbacked" as const,
                              detail: f.detail,
                            })),
                          ]}
                        />
                      </EditableBody>
                    </section>

                    <Checks
                      flags={item.flags}
                      riskScore={item.risk_score}
                      checked={checked}
                      approved={item.status === "approved" || item.status === "final"}
                      checking={
                        checkingNow && (
                          <span role="status" className="inline-flex items-center gap-1 text-meta text-activity">
                            <Spinner className="size-3.5" />
                            Checking now
                          </span>
                        )
                      }
                    />
                    <Claims detail={detail} checked={checked} />
                    <Confidence detail={detail} />
                    <Gaps
                      inferences={item.unsupported_inferences}
                      questions={detail.openQuestions}
                    />
                  </>
                )}
              </article>
            </div>

            {item && (
              <ActionBar
                rfpId={rfp_id}
                responseItemId={item.response_item_id}
                requirementId={r.requirement_id}
                label={r.label}
                version={item.version}
                latestVersion={detail.latestVersion ?? item.version}
                status={item.status}
                overrides={overrides}
                askTo={askTo}
                nextHref={nextHref}
                domains={domains}
                approve={approveAnswer.bind(null, rfp_id)}
                save={saveEdit.bind(null, rfp_id)}
                restore={restoreAnswer.bind(null, rfp_id)}
                restorable={detail.restorable}
                latestApproved={detail.versions[0]?.status === "approved" || detail.versions[0]?.status === "final"}
                sendBack={sendAnswerBack.bind(null, rfp_id)}
                askExpert={draftQuestion.bind(null, rfp_id)}
                linkQuestion={approveQuestionDispatch.bind(null, rfp_id)}
                runChecks={runGovernanceChecks}
                checkingNow={checkingNow}
                checked={checked}
                people={roster}
                createLink={createReviewLink.bind(null, rfp_id, item.response_item_id)}
              />
            )}
          </div>
        </ActsProvider>
        )}
      </WriteSplit>
    </div>
  );
}
