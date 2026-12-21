
import { clip } from "@/lib/text/clip";
import { takeOffExhibitAction, uploadPicture } from "../exhibits/actions";
import { ClipboardCheck, PenLine } from "lucide-react";
import { Card } from "@/components/tsi/card";
import { AnswerExhibits, UploadSlot } from "@/components/exhibits/answer-exhibits";
import { exhibitsOf, figuresOf, questionsOf } from "@/lib/exhibits/read";
import { AnswerFigures, FiguresProvider } from "@/components/exhibits/answer-figure";
import { plainText } from "@/lib/text/rich";
import { Spinner } from "@/components/ui/spinner";
import { monthDay, weekdayMonthDay } from "@/lib/format/date";
import { SheetMarks, type SheetMarksView } from "@/components/write/sheet-marks";
import { AnswerFields, SLOT_HEADER } from "@/components/write/answer-fields";
import { usd, usdFine } from "@/lib/format/money";
import { suggestCostUsd } from "@/lib/write/suggested-mark-run";
import Link from "@/components/ui/link";
import { EmptyState } from "@/components/tsi/empty-state";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { notFound } from "next/navigation";
import { label } from "@/components/rfp/labels";
import { AutoRefresh } from "@/components/extract/auto-refresh";
import { currentResponse, savedFirst } from "@/lib/domain/latest-version";
import { Settle } from "@/components/write/settle";
import { encodeFlag } from "@/components/tsi/governance-map";
import {
  ActionBar,
  ActsProvider,
  AskExpertLink,
  DraftThisAnswer,
  EditableBody,
  type OverriddenFlag,
} from "@/components/write/answer-acts";
import { AnswerBody } from "@/components/write/answer-body";
import { flagPhrase, stripMarkers, unbackedSentences } from "@/components/write/citations";
import { AnswerList } from "@/components/write/answer-list";
import { CommentOnAnswer, CommentThreads } from "@/components/write/comment-threads";
import { commentPeople, openCounts, threadsByQuestion, threadsForYou } from "@/lib/comments/comments";
import { count } from "@/lib/format/count";
import { type OwnerPerson } from "@/components/write/owner-sheet";
import { ListActs } from "@/components/write/list-acts";
import { DrafterReads } from "@/components/write/drafter-reads";
import { AnswerStepArrows, NextUndrafted, WriteSplit } from "@/components/write/write-split";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { ExpertLine } from "@/components/write/expert-line";
import { RevisedLine, ReviseButton, RevisionNotes, type NoteLine } from "@/components/write/revise-answer";
import { kindsPhrase } from "@/lib/draft/revise";
import { otherSpeed, SPEED_NOTE } from "@/lib/draft/speed-words";
import { ExpertThread, type AnswerReview, type ExpertAsk } from "@/components/write/expert-thread";
import { ContractLine } from "@/components/write/contract-line";
import { SameQuestionLine } from "@/components/write/same-question-line";
import { CarryLine } from "@/components/write/carry-line";
import { carryLine } from "@/lib/library/carry";
import { decideInboxCandidate } from "@/app/content/actions";
import { SUMMARY_MIN_ANSWERS } from "@/lib/draft/summary";
import { maybeLinkReworded } from "@/lib/write/reworded";
import type { AnswerNote } from "@/lib/write/answer-notes";
import { answersPage } from "@/lib/write/answers-page";
import { matchesFrom, sourceWords } from "@/lib/write/last-time";
import { filterOf, matchesFilter } from "@/lib/write/answer-filters";
import { declineWords } from "@/lib/write/starts";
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
import { writingTeam } from "@/lib/write/owners";
import { AskBuyer } from "@/components/write/ask-buyer";
import { askBuyerAction } from "../qa/actions";
import { setQuestionPrintAction } from "../requirements/actions";
import { ANSWER_ONLY_LINE } from "@/lib/extract/question-print-words";
import { destinations, leavesWord } from "@/lib/extract/destinations";
import { expertLine } from "@/lib/draft/batch";
import { takesWord } from "@/lib/export/takes-word";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { openSentAskNames } from "@/lib/review/states";
import type { AnswerFilter } from "@/lib/write/answers";
import { VERDICT_WORDS } from "@/lib/library/expert-verdict-words";
import { setPersonAway } from "@/app/today/directory-actions";
import { putBackPreview, takeBackPreview } from "@/lib/draft/take-back";
import { setDraftingSpeedAction, applyDraftingNotesAction, approveCleanAnswersAction, checkConsistencyAction, copySameAnswerAction, saveDraftingNotes, draftOneAnswer, draftRemainingAnswers, reviseAnswer, startFromLastTimeAction, stopDraftingRun, takeBackFirstDrafts, putBackFirstDrafts, undoRevision, unlinkSameQuestionAction, markOptionsAction, decideRfpChange, writeBestGuessAction, markSheetAction, clearSheetMarkAction, sheetCostAction, takeSuggestedMarkAction, suggestMarkAction, setFieldAction, takeFieldOffAction, putFieldBackAction, redraftUntouchedAnswers, undoRedraft } from "./actions";
import { redraftLine, redraftPreview } from "@/lib/draft/redraft-run";
import { redraftBackPreview } from "@/lib/draft/redraft";
import { BestGuessBlock, LibraryGap, WriteBestGuess } from "@/components/write/best-guess";
import { fromGuess, guessView } from "@/lib/write/best-guess-view";
import { blanksOf } from "@/lib/draft/blanks";
import { guessRefused } from "@/lib/draft/best-guess";
import { QuestionBoxes } from "@/components/write/question-boxes";
import { withChoice } from "@/lib/write/checkbox-options";
import { assignQuestionOwner } from "./owner-actions";
import { runGovernanceChecks } from "./governance-actions";
import { createReviewLink } from "./review-link-actions";
import {
  approveAnswer,
  approveQuestionDispatch,
  approveWithoutExpert,
  draftQuestion,
  restoreAnswer,
  saveEdit,
  sendAnswerBack,
  writeAnswer,
} from "../review/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { DraftingNotes } from "@/components/write/drafting-notes";
import { NOTES_CHARS } from "@/lib/draft/notes";
import { AI_UNTOUCHED_LINE } from "@/lib/draft/authorship";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { libraryScopeLine } from "@/lib/draft/library-scope";
import { leadInOf } from "@/lib/write/lead-in";
import { LeadInNote } from "@/components/write/lead-in-note";
import { notDrafted } from "@/lib/write/not-drafted";
import { teamDay } from "@/lib/time/days";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { isApprovedStatus } from "@/lib/review/approved";


export const metadata = { title: "Answers · Signet" };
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
  const canWrite = await seesRfpEdits(db, rfp_id);
  // Review › To approve renders this page at its own path, opening on the answers waiting for approval.
  const approveView = query.view === "approve";
  const basePath = `/rfps/${rfp_id}/${approveView ? "review/approve" : "drafting"}`;
  const defaultFilter: AnswerFilter = approveView ? "review" : "all";

  const now = new Date();
  // D-124: reworded repeats are found in the background; the note reads what was found.
  maybeLinkReworded(db, gateway, rfp_id);
  const page = await answersPage(db, rfp_id, signed, query, defaultFilter, now);
  if (!page) notFound();
  if (page.empty) {
    // The link goes where the next step is. Questions come from Requirements, read from the package's files (D-151).
    const attested = page.hasReadFiles;
    // Review › To approve before anything is drafted: one gated line, and the way back to Draft.
    if (approveView) return <EmptyState icon={ClipboardCheck} className="px-4 @xl:px-7" title="Nothing to approve until answers are drafted." action={<TextLink href={`/rfps/${rfp_id}/drafting`}>Go to Draft</TextLink>} />;
    return (
      // Rule 14: one sentence and one act, left-aligned.
      <EmptyState
        icon={PenLine}
        className="px-4 @xl:px-7"
        title="No questions yet. Extraction fills this list with every requirement it reads as a question."
        action={<TextLink href={attested ? `/rfps/${rfp_id}/requirements` : `/rfps/${rfp_id}/package`}>{attested ? "Open Requirements" : "Add the package files to extract questions"}</TextLink>}
      />
    );
  }

  const { rows, filter, selectedId, emptyFilter, next, detail, checked, remaining, held, clean, declines, perDraft, draftingNotes, consistency, job, drafting, checkingNow, domains, askTo, chosenTo, roster, waiting, last, reused, cover, chosen, decline, sentBack, isLatest, revisionAsks, revision, questionsDue, canAskBuyer, term, labelOf, summary, pendingChanges, aiUntouched } = page;
  const nextHref = next
    ? `${basePath}?${new URLSearchParams({ requirement: next.requirement_id, ...(filter !== defaultFilter ? { filter } : {}), ...(query.q ? { q: query.q } : {}) })}`
    : null;
  // D-15 (rule 14): To approve with nothing waiting is one count line and one sentence, with no list column or filter beside a blank pane.
  if (approveView && emptyFilter && filter === "review" && !query.q) {
    const todraft = rows.filter((row) => filterOf(row) === "todraft").length;
    // D-480: the Draft list's "approved" state is done (a filled slot counts), so the line says done.
    const done = rows.filter((row) => filterOf(row) === "approved").length;
    return (
      <div className="flex flex-col gap-1 pt-4">
        {/* A Draft all run elsewhere still lands here without a reload. */}
        <AutoRefresh active={drafting || checkingNow} />
        <p className="text-meta text-tertiary tabular-nums">{done} of {rows.length} done</p>
        {todraft === rows.length ? (
          <EmptyState icon={ClipboardCheck} className="px-0" title="Nothing to approve until answers are drafted." action={<TextLink href={`/rfps/${rfp_id}/drafting`}>Go to Draft</TextLink>} />
        ) : (
          <EmptyState
            icon={ClipboardCheck}
            className="px-0"
            title={todraft ? "Nothing to approve until answers are drafted." : "Nothing waiting for approval."}
            body={todraft ? `${notDrafted(todraft)}.` : undefined}
            // Drafting is Draft's work: the link goes there, not to a To approve list filtered to drafts.
            action={todraft ? <TextLink href={`/rfps/${rfp_id}/drafting?filter=todraft`}>Go to Draft</TextLink> : undefined}
          />
        )}
      </div>
    );
  }

  const item = detail.item;
  const carry = item ? carryLine(db, item.response_item_id) : null;
  // D-430: the newest version, who saved it and its words, so an edit open when it arrives keeps its words and says so.
  const newest = item && selectedId ? currentResponse(db, selectedId) : undefined;
  const latestSaved = newest ? { ...savedFirst(db, newest), words: newest.response_text } : null;
  const declined = declines.size;
  const me = signed.name;
  // A viewer reads the answers; every act on them is a writer's (ListActs says so once).
  // The actor can take questions themself; that is what the Mine filter matches.
  // D-302: a question's Writer comes from the writing team, never an expert.
  const owners: OwnerPerson[] = [{ id: signed.actorId, name: `${me} (you)`, department: null }, ...writingTeam(db).filter((p) => p.id !== signed.personId)];
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));

  // The list's filter can fold into a select, so the exception a person must see stays on the count line.
  const flagged = rows.filter((row) => matchesFilter(row, "flagged")).length;
  // D-204: open comment threads by question, for the list's Comments filter and the count line.
  const openComments = openCounts(db, rfp_id);
  const openTotal = [...openComments.values()].reduce((n, c) => n + c, 0);
  const forYou = threadsForYou(db, [signed.personId, signed.actorId], { rfp_ids: [rfp_id] });
  const tail = `${flagged ? ` · ${flagged} flagged` : ""}${openTotal ? ` · ${count(openTotal, "open comment")}${forYou.length ? `, ${forYou.length} for you` : ""}` : ""}${declined ? ` · ${declined} the library could not answer` : ""}${waiting ? ` · ${expertLine(waiting)}` : ""}`;
  const remainingHint =
    drafting && job
      ? `${(job.payload as { autopilot?: boolean }).autopilot ? "First drafts by Signet: " : ""}${job.progress_message ?? "Starting"} (${Math.round(job.progress * 100)}%)`
      : remaining === 0
        ? held.count > 0
          ? `${held.count === 1 ? "1 question waits" : `${held.count} questions wait`} on ${held.words === held.count ? "scanned pages" : held.words > 0 ? "the requirements list or scanned pages" : "the requirements list"}${tail}`
          : `Every question the library can answer has a draft${tail}`
        : `${notDrafted(remaining)}${tail}`;

  // D-506 step 2: first drafts start with no press, so the newest run can be taken back whole while anything of it is left.
  const back = !drafting && canWrite ? takeBackPreview(db, rfp_id) : null;
  const firstDraftsBack = back?.ok ? { changes: back.changes.size + back.guesses, run: takeBackFirstDrafts, undo: putBackFirstDrafts } : null;
  // D-506b: and what was taken back can be put back, so a take back is not final either.
  const putBack = !drafting && canWrite ? putBackPreview(db, rfp_id) : null;
  const firstDraftsPutBack = putBack?.ok ? { changes: putBack.drafts + putBack.guesses, run: putBackFirstDrafts } : null;
  // D-595: answers only the older drafter wrote can be drafted again, and the newest redraft undone.
  const redraftView = !drafting && canWrite ? await redraftPreview(db, rfp_id) : null;
  const redraft = redraftView && redraftView.fits > 0 ? { fits: redraftView.fits, line: redraftLine(redraftView), run: redraftUntouchedAnswers, undo: undoRedraft } : null;
  const redraftBack = !drafting && canWrite ? redraftBackPreview(db, rfp_id) : null;
  const undoRedraftView = redraftBack?.ok && redraftBack.back > 0 ? { back: redraftBack.back, run: undoRedraft } : null;

  const r = detail.requirement;
  // D-222: the RFP's exhibits, split into the ones tied to this answer and the rest.
  const exhibits = exhibitsOf(db, rfp_id);
  const tiedHere = exhibits.filter((e) => e.ties.some((t) => t.requirement_id === r.requirement_id));
  const otherExhibits = exhibits.filter((e) => !tiedHere.includes(e));
  // D-233: the graphics the answers can show, and the editor too.
  const figures = figuresOf(db, rfp_id);
  const reqOption = { requirement_id: r.requirement_id, label: r.label, text: r.text };
  const threads = threadsByQuestion(db, rfp_id, [signed.personId, signed.actorId], { requirement_ids: [r.requirement_id] }).get(r.requirement_id) ?? [];
  const today = teamDay(now);
  const day = (iso: string | null) => (iso ? weekdayMonthDay(iso) : "");
  const declinedLine = decline ? declineWords(decline) : null;
  // D-423: a best guess waiting for a person, and whether this question may take one at all.
  const guess = canWrite || item ? guessView(db, r.requirement_id, detail.latestVersion ?? null, now) : null;
  const noGuess = guessRefused(r.category);
  const guessCost = perDraft ? `About ${usd(perDraft)}.` : null;
  // D-593 PR C: what one suggested mark costs, said beside Suggest a mark and Suggest again.
  const markCost = detail?.requirement.sheet_marks ? await suggestCostUsd(db, rfp_id) : null;
  const asksForChange: NoteLine[] = revisionAsks.map((n) => ({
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
  const asks: ExpertAsk[] = page.asks.map((q) => {
    const state = q.closed
      ? `no longer needed: approved without their input by ${q.closed.by}, ${day(q.closed.at)}`
      : q.answer
      ? `answered ${day(q.answer.at)}`
      : q.overdue
        ? `late${q.due_at ? ` since ${day(q.due_at)}` : ""}`
        : q.status === "pending_dispatch_approval" || q.status === "draft"
          ? "drafted, not sent yet"
          : `waiting${q.due_at ? `, due ${day(q.due_at)}` : ""}`;
    return { id: q.id, person: q.person?.name ?? null, subject: q.subject, state, overdue: q.overdue, answer: q.answer?.text ?? null, note: q.answer?.note ?? null, reason: q.closed?.reason || null, href: `/rfps/${rfp_id}/review?q=${q.id}` };
  });
  const reviews: AnswerReview[] = page.reviews.map(({ request: q, reviewer }) => ({
    id: q.review_id,
    person: reviewer,
    state: q.status === "completed" && q.action ? `${VERDICT_WORDS[q.action as keyof typeof VERDICT_WORDS] ?? "Answered"}, ${day(q.completed_at)}` : `link open until ${day(q.expires_at)}`,
    attention: q.status === "completed" && q.action !== "approve_accurate" && q.action !== "approve_with_conditions",
    reason: q.reason,
    conditions: q.conditions,
    older: item && q.version != null && q.version < item.version ? `version ${q.version}` : null,
    href: `/rfps/${rfp_id}/review?view=packets`,
  }));
  const sameHref = (id: string) => `${basePath}?requirement=${id}${filter !== defaultFilter ? `&filter=${filter}` : ""}`;
  const link = "font-semibold text-foreground underline-offset-2 hover:underline focus-visible:focus-ring";
  // The notes read lib/write/answer-notes.ts, as the Document's margin does; Answers shows them whole, with their links.
  const noteNode = (n: AnswerNote): React.ReactNode => {
    switch (n.type) {
      case "changed": {
        const c = n.change;
        return c.kind === "retired" ? (
          <p key={n.key} className="mt-1 text-table text-pretty text-gov-unverified">
            {c.retired === 1 ? "A library entry this cites has" : `${c.retired} library entries this cites have`} been archived or replaced since it was written, including {c.title.replace(/[.\s]+$/, "")}. Redraft it from current sources before it goes out.
          </p>
        ) : (
          <p key={n.key} className="mt-1 text-table text-pretty text-gov-unverified">
            The library text this cites changed after it was {n.approved ? "approved" : "written"}: {c.title.replace(/[.\s]+$/, "")}, version {c.version}
            {c.changed_by ? ` by ${c.changed_by}` : ""}.{" "}
            {n.approved ? "If it is still correct, send it back and approve it again. If not, redraft it." : "Read it against the new version before you approve it."}
          </p>
        );
      }
      case "question_changed":
        return (
          <p key={n.key} className="mt-1 text-table text-pretty text-gov-unverified">
            The{" "}
            <Link href={n.href} className={link}>
              question&rsquo;s words
            </Link>{" "}
            changed after this was written. {n.approved ? "It was approved; read it again against them." : "Read it against them, or redraft it, before you approve it."}
          </p>
        );
      case "addendum":
        return (
          <p key={n.key} className="mt-1 text-table text-pretty text-muted-foreground">
            <Link href={n.href} className={link}>
              {n.name}
            </Link>{" "}
            mentions this question and nobody has checked it yet: &ldquo;{n.excerpt}&rdquo;
          </p>
        );
      case "buyer": {
        const q = n.question;
        return (
          <p key={n.key} className="mt-1 text-table text-pretty text-muted-foreground">
            {q.status === "answered" ? (
              <>
                <Link href={n.href} className={link}>
                  The buyer answered
                </Link>
                {q.source_name ? ` in ${q.source_name}` : ""}: <span className="text-foreground">&ldquo;{q.answer_text}&rdquo;</span>
              </>
            ) : (
              <>
                <Link href={n.href} className={link}>
                  {q.status === "sent" ? `Asked the buyer${q.sent_at ? ` ${day(q.sent_at)}` : ""}` : "A question for the buyer, not sent yet"}
                </Link>
                : &ldquo;{q.question_text}&rdquo;
              </>
            )}
          </p>
        );
      }
      case "restricted":
        return (
          <p key={n.key} className="mt-1 text-table text-pretty text-gov-unverified">
            Cites {n.entries.length === 1 ? "a restricted library entry" : "restricted library entries"}:{" "}
            {n.entries.map((x, i) => (
              <span key={x.id}>
                {i > 0 && (i === n.entries.length - 1 ? " and " : ", ")}
                <Link href={`/content/${x.id}`} className={link}>
                  {x.title.replace(/[.\s]+$/, "")}
                </Link>{" "}
                ({x.words})
              </span>
            ))}
            . Check it belongs in this bid, and that anyone named agreed to be, before it goes out.
          </p>
        );
      case "same": {
        const same = n.same;
        return (
          <SameQuestionLine
            key={n.key}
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
        );
      }
    }
  };
  // The notes about this question, shown whole when there's one and folded when there are more.
  // D-127: an executive summary or cover letter is drafted from the rest of the bid.
  const notes: Array<{ key: string; kind: string; urgent: boolean; node: React.ReactNode }> = [
    ...page.notes.map((n) => ({ key: n.key, kind: n.kind, urgent: n.urgent, node: noteNode(n) })),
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
    // D-226: what the library does with this approved answer.
    ...(carry ? [{ key: "library", kind: "the library", urgent: false, node: <CarryLine key="library" line={carry} keep={decideInboxCandidate} canWrite={canWrite} /> }] : []),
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
    reused ? `From ${sourceWords(reused)}` : null,
  ].filter(Boolean) as string[];

  // The marks on the answer's words: the body draws them, and the editor keeps them while the words are edited.
  const added = item?.added_words ?? [];
  const marks = item
    ? [
        ...item.flags
          .filter((f) => f.verdict === "blocked" || f.verdict === "red")
          .map((f) => ({ phrase: flagPhrase(f), tone: f.verdict === "blocked" ? ("blocked" as const) : ("contradicts" as const), detail: f.detail })),
        // Sentences no source backs, so the reviewer reads those first.
        ...unbackedSentences(item.flags).map((f) => ({ phrase: f.phrase, tone: "unbacked" as const, detail: f.detail })),
        // D-540: words a person added through Ask hold no source, checked or not, so they stay marked with who added them.
        ...added.map((a) => ({ phrase: a.words, tone: "unbacked" as const, detail: `${a.by} added these words through Ask. No source holds them.` })),
        // D-423: a kept best guess's blanks, which stop the bid until a person fills or removes them.
        ...blanksOf(item.response_text).map((b) => ({ phrase: b, tone: "blank" as const, detail: "To confirm. Fill this or remove it before the bid goes out." })),
      ]
    : [];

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
    <FiguresProvider rfpId={rfp_id} figures={figures}>
    <div data-page-bleed data-page-panes className="@container h-full min-h-0">
      <AutoRefresh active={drafting || checkingNow || draftingNotes.running || consistency.running} />
      <WriteSplit
        current={selectedId}
        list={
          <AnswerList
          rows={rows}
          comments={Object.fromEntries(openComments)}
          forYou={[...new Set(forYou.map((t) => t.requirement_id))]}
          selectedId={selectedId}
          basePath={basePath}
          status={approveView ? null : remainingHint}
          header={
            // Keyed: the list renders this beside its own controls, and an unkeyed element from the server warns there.
            <div key="header" className="flex flex-col gap-2">
            {/* D-196: questions read from a file wait on a person's confirm of its list before they are drafted. */}
            {held.count - held.words > 0 && !approveView && (
              <p className="max-w-measure text-table text-pretty">
                <b className="font-semibold">Drafting waits on the requirements list.</b> {held.count - held.words === 1 ? "1 question" : `${held.count - held.words} questions`} from {held.files.join(" and ")} wait until someone confirms {held.files.length === 1 ? "its list" : "their lists"} against the RFP{held.both > 0 ? `, and checks the scanned words of ${held.both === 1 ? "1 of them" : `${held.both} of them`}` : ""}.{" "}
                <TextLink inline href={`/rfps/${rfp_id}/requirements`}>
                  {canWrite ? "Confirm the list on Requirements" : "See the list on Requirements"}
                </TextLink>
              </p>
            )}
            {/* Parsing step 4: a question read from a scanned page waits on a person checking its words against the page. */}
            {held.words > 0 && !approveView && (
              <p className="max-w-measure text-table text-pretty">
                <b className="font-semibold">Drafting waits on scanned pages.</b> {held.words === 1 ? "1 question waits" : `${held.words} questions wait`} until someone checks {held.words === 1 ? "its words" : "their words"} against the page.{" "}
                <TextLink inline href={`/rfps/${rfp_id}/requirements?check=words`}>
                  {canWrite ? "Check the words on Requirements" : "See them on Requirements"}
                </TextLink>
              </p>
            )}
            <ListActs
              key="acts"
              rfpId={rfp_id}
              actorId={signed.actorId}
              remaining={remaining}
              cost={perDraft ? `about ${usd(perDraft * remaining)}` : null}
              reads={<DrafterReads db={db} rfpId={rfp_id} />}
              running={drafting}
              draftAll={draftRemainingAnswers}
              stop={stopDraftingRun}
              lastTime={last && last.ready > 0 ? { from: matchesFrom(last, last.matches.filter((m) => m.sent && !m.rework && !m.drafted)), ready: last.ready } : null}
              startFromLastTime={startFromLastTimeAction}
              clean={clean}
              approveClean={approveCleanAnswersAction}
              review={approveView}
              scope={libraryScopeLine(db, rfp_id)}
              takeBack={firstDraftsBack}
              putBack={firstDraftsPutBack}
              redraft={redraft}
              undoRedraft={undoRedraftView}
            />
            {canWrite && !approveView && (
            <DraftingNotes
              quiet
              rfpId={rfp_id}
              view={{ notes: draftingNotes.notes, targets: draftingNotes.targets.length, approved: draftingNotes.approved, waiting: pendingChanges, running: draftingNotes.running, consistency, speed: { speed: draftingNotes.speed.speed, owner: draftingNotes.speed.from === "owner" ? draftingNotes.speed.owner : null }, speedToApply: draftingNotes.speedToApply }}
              costEach={perDraft || null}
              maxChars={NOTES_CHARS}
              save={saveDraftingNotes}
              apply={applyDraftingNotesAction}
              checkConsistency={checkConsistencyAction}
              setSpeed={setDraftingSpeedAction}
            />
            )}
            </div>
          }
        />
        }
      >
        {emptyFilter ? (
          // Change 7: the list says why it is empty; the answer pane holds nothing rather than a second empty state.
          <div className="min-h-0 min-w-0 flex-1" />
        ) : (
        // D-430: keyed by the question, not the version, so a newer version arriving mid-edit never throws the typed words away.
        <ActsProvider key={selectedId} text={item?.response_text ?? ""} domain={cover?.domain ?? null} shown={item ? { response_item_id: item.response_item_id } : null} latest={latestSaved}>
          <div className="@container/col flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1 overflow-y-auto">
              <article
                id="answer"
                tabIndex={-1}
                aria-labelledby="question"
                className="flex max-w-[760px] flex-col gap-4 px-(--gutter) pt-5 pb-10 outline-none"
              >
                <header className="flex flex-col gap-1.5">
                  <div className="flex items-start gap-3">
                  <p className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-0.5 text-table text-muted-foreground">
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
                  {/* J and K walk the list; these are the same steps for a mouse or a finger. Navigation, so no Ask way by design. */}
                  <AnswerStepArrows className="-my-0.5" />
                  </div>
                  {/* The RFP header owns the page's h1. */}
                  <LeadInNote rows={leadInOf(db, rfp_id, r.requirement_id)} />
                  <h2 id="question" className="text-title-sm font-semibold text-pretty">
                    {r.boxes ? withChoice(r.text, r.boxes.marked) : r.text}
                  </h2>
                  {!r.question_print && <p className="text-meta text-muted-foreground">{ANSWER_ONLY_LINE}</p>}
                  {r.boxes && <QuestionBoxes key={`boxes-${r.requirement_id}-${r.boxes.marked.join("|")}`} rfpId={rfp_id} requirementId={r.requirement_id} boxes={r.boxes} canWrite={canWrite} mark={markOptionsAction} />}
                  {/* D-305: on a phone each act on this line (Assign, Ask the buyer, Ask an expert, Comment) is 44 px tall. */}
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-table pointer-coarse:items-center pointer-coarse:[&_button]:inline-flex pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:items-center">
                    {/* D-650: with the team features off an answer with no writer does not ask for one; Assign questions still gives it one. */}
                    {(r.owner_id || teamFeaturesOn()) && (
                    <div className="flex items-baseline gap-2">
                      <span className="shrink-0 text-muted-foreground">Writer</span>
                      <OwnerPicker
                        key={r.requirement_id}
                        ownerName={
                          r.owner_id
                            ? r.owner_id === signed.actorId
                              ? `${me} (you)`
                              : actorName(r.owner_id, rosterNames)
                            : null
                        }
                        ownerId={r.owner_id}
                        people={owners}
                        noun="writer"
                        assign={assignQuestionOwner.bind(null, rfp_id, r.requirement_id)}
                      />
                    </div>
                    )}
                    {(chosen || cover) && teamFeaturesOn() && <ExpertLine key={`expert-${r.requirement_id}`} inline cover={cover} chosen={chosen} today={today} setAway={setPersonAway} />}
                    {canAskBuyer && canWrite && (
                      <AskBuyer key={`buyer-${r.requirement_id}`} rfpId={rfp_id} requirementId={r.requirement_id} label={r.label} due={questionsDue ? weekdayMonthDay(questionsDue) : null} ask={askBuyerAction} />
                    )}
                    {/* Rule 10: with no draft yet the empty state holds Draft this answer and Write it yourself; asking an expert is a quiet link here. A declined draft's card leads with it instead. */}
                    {canWrite && !item && !declinedLine && r.response_type !== "file_upload" && <AskExpertLink />}
                    {canWrite && <CommentOnAnswer requirementId={r.requirement_id} responseItemId={item && isLatest ? item.response_item_id : null} />}
                  </div>
                  {/* D-451: the buyer's X columns for this row, shown only when the reader found them; no file is opened here. */}
                  {r.sheet_marks && (
                    <SheetMarks
                      key={`marks-${r.requirement_id}`}
                      rfpId={rfp_id}
                      requirementId={r.requirement_id}
                      canWrite={canWrite}
                      view={sheetMarksView(r.sheet_marks, rosterNames)}
                      mark={markSheetAction}
                      clear={clearSheetMarkAction}
                      cost={sheetCostAction}
                      takeSuggested={takeSuggestedMarkAction}
                      suggest={suggestMarkAction}
                      hasAnswer={!!item}
                      suggestCost={markCost ? `(about ${usdFine(markCost)})` : null}
                    />
                  )}
                  <ExpertThread asks={asks} reviews={reviews} hasDraft={!!item} />
                  {notes.length === 1 && notes[0].node}
                  {notes.length > 1 && (
                    // The lines under the answer, folded into one.
                    <details className="group mt-1 text-table" open={notes.some((n) => n.urgent) && notes.length <= 2}>
                      <summary
                        className={`w-fit cursor-default list-none rounded-xs hover:underline focus-visible:focus-ring [&::-webkit-details-marker]:hidden ${notes.some((n) => n.urgent) ? "font-semibold text-foreground" : "text-muted-foreground"}`}
                      >
                        {notes.length} things to know: {notes.map((n) => n.kind).join(", ")}
                        <span aria-hidden className="ml-1 inline-block transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90">
                          ›
                        </span>
                      </summary>
                      <div className="flex flex-col">{notes.map((n) => n.node)}</div>
                    </details>
                  )}
                  {/* D-204: the threads on this answer, as the Document's margin shows them. */}
                  {(threads.length > 0 || canWrite) && (
                    <div className="mt-1 flex max-w-measure flex-col gap-2 text-table empty:hidden">
                      <CommentThreads rfpId={rfp_id} requirementId={r.requirement_id} label={r.label} threads={threads} canWrite={canWrite} me={me} people={canWrite ? commentPeople(db, [signed.personId, signed.actorId]) : []} />
                    </div>
                  )}
                </header>

                {r.response_type === "file_upload" ? (
                  <UploadSlot key={`slot-${r.requirement_id}`} rfpId={rfp_id} req={reqOption} tied={tiedHere} others={otherExhibits} canWrite={canWrite} />
                ) : !item && !canWrite ? (
                  <p className="text-table text-muted-foreground">No draft yet.</p>
                ) : !item ? (
                  <DraftThisAnswer
                    rfpId={rfp_id}
                    requirementId={r.requirement_id}
                    costLine={
                      perDraft ? `About ${usd(perDraft)} for this draft.` : null
                    }
                    run={draftOneAnswer}
                    domains={domains}
                    askTo={askTo}
                    chosenTo={chosenTo}
                    declined={declinedLine}
                    held={held.selected}
                    heldWords={held.selected_words}
                    heldList={held.selected_list}
                    askExpert={draftQuestion.bind(null, rfp_id)}
                    linkQuestion={approveQuestionDispatch.bind(null, rfp_id)}
                    write={writeAnswer.bind(null, rfp_id)}
                    edit={saveEdit.bind(null, rfp_id)}
                    characterLimit={r.character_limit}
                  />
                ) : null}
                {/* D-423: a question the library could not answer at all can take a best guess: the shape, with every TSI fact a blank. */}
                {!item && r.response_type !== "file_upload" && (guess || (canWrite && declinedLine)) && (
                  <div className="mt-3 flex flex-col gap-3">
                    {guess ? (
                      <BestGuessBlock rfpId={rfp_id} requirementId={r.requirement_id} guess={guess} me={me} cost={guessCost} canWrite={canWrite} decide={decideRfpChange} write={writeBestGuessAction} quiet />
                    ) : noGuess ? (
                      <p className="text-meta text-muted-foreground">{noGuess}</p>
                    ) : (
                      <WriteBestGuess rfpId={rfp_id} requirementId={r.requirement_id} cost={guessCost} write={writeBestGuessAction} />
                    )}
                  </div>
                )}
                {r.response_type === "file_upload" || !item ? null : (
                  <>
                    {detail.approval &&
                      isApprovedStatus(item.status) && (
                        <Settle at={detail.approval.at}>
                          <DecisionBanner
                            approval={detail.approval}
                            version={item.version}
                            flags={item.flags}
                            nextVersion={
                              canWrite ? (detail.latestVersion ?? item.version) + 1 : null
                            }
                          />
                        </Settle>
                      )}

                    {asksForChange.length > 0 && canWrite ? (
                      <RevisionNotes rfpId={rfp_id} requirementId={r.requirement_id} notes={asksForChange} cost={perDraft ? `about ${usd(perDraft)}` : null} revise={reviseAnswer} />
                    ) : sentBack && (
                      <p className="-mb-3 text-table text-pretty text-attention">
                        Sent back by {actorName(sentBack.actor_id, rosterNames)} on {day(sentBack.at)}
                        {sentBack.reason ? `: “${sentBack.reason.replace(/[.\s]+$/, "")}.”` : "."} Edit it or redraft it, and it comes back for review.
                      </p>
                    )}
                    <Card
                      attrs={{ "aria-label": `Answer, version ${item.version}` }}
                      bodyClassName="px-6 pt-4 pb-6"
                    >
                      {/* D-563: beside other cells to fill, the answer's own cell is named by the buyer's header. */}
                      {r.answer_label && <p className={`mb-1 ${SLOT_HEADER}`}>{r.answer_label}</p>}
                      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-table text-muted-foreground">
                        <span className="tabular-nums">
                          Version {item.version} ·{" "}
                          {answerLength(item.response_text).toLocaleString()}{" "}
                          characters
                          {r.character_limit &&
                          answerLength(item.response_text) > r.character_limit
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
                                {/* Revise is the card's one act, a link; the version picker is drawn as a select. */}
                        <span role="group" aria-label="Answer actions" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {revision && canWrite && <RevisedLine rfpId={rfp_id} responseItemId={item.response_item_id} fromVersion={revision.from_version} what={kindsPhrase(revision.kinds)} undo={undoRevision} />}
                        {canWrite && isLatest && asksForChange.length === 0 && <ReviseButton rfpId={rfp_id} requirementId={r.requirement_id} cost={perDraft ? `about ${usd(perDraft)}` : null} revise={reviseAnswer} other={{ label: otherSpeed(draftingNotes.speed.speed) === "full" ? "Write it fuller" : "Write it shorter", note: SPEED_NOTE[otherSpeed(draftingNotes.speed.speed)] }} />}
                        {/* A writer finds Redraft, Tie an exhibit, Put a picture in and Word copy in the bar's More; with no bar, Word copy stays here. */}
                        {takesWord(signed.role) && !canWrite && (
                          <a
                            href={`/rfps/${rfp_id}/export/word?requirement=${r.requirement_id}`}
                            download
                            className={LINK_ALONE}
                          >
                            Word copy
                          </a>
                        )}
                        <VersionSelect
                          basePath={basePath}
                          requirementId={r.requirement_id}
                          versions={detail.versions}
                          current={item.version}
                        />
                        </span>
                      </div>
                      {/* Derived on read, so it goes the moment someone changes the words. */}
                      {/* To approve says it beside Approve instead, so a screen says it once. */}
                      {added.map((a) => (
                        <p key={a.words} className="-mt-1 mb-3 text-meta text-pretty text-muted-foreground">
                          {a.by} added these words through Ask, and no source holds them: &ldquo;{clip(a.words, 200)}&rdquo;
                        </p>
                      ))}
                      {aiUntouched && !approveView && <p className="-mt-1 mb-3 text-meta text-muted-foreground">{AI_UNTOUCHED_LINE}</p>}
                      {detail.sourceSet === null && item.ai_run_id && (
                        <p className="mb-3 text-meta text-tertiary">
                          The sources the draft saw were not recorded for this version, so citations
                          show as &ldquo;source&rdquo;.
                        </p>
                      )}
                      <EditableBody characterLimit={r.character_limit} sourceSet={detail.sourceSet} figures={{ rfpId: rfp_id, figures, add: { upload: uploadPicture.bind(null, rfp_id), takeOff: takeOffExhibitAction.bind(null, rfp_id) } }} flagged={marks}>
                        <AnswerFigures requirementId={r.requirement_id} text={item.response_text} canWrite={canWrite && item.version === detail.latestVersion}>
                        <AnswerBody
                          text={item.response_text}
                          responseItemId={item.response_item_id}
                          sourceSet={detail.sourceSet}
                          passages={detail.passages}
                          flagged={marks}
                        />
                        </AnswerFigures>
                      </EditableBody>
                    </Card>

                    {/* D-563: the row's other cells in the buyer's spreadsheet, each under the buyer's header. */}
                    {r.fields.length > 0 && (
                      <AnswerFields
                        key={`fields-${r.requirement_id}`}
                        rfpId={rfp_id}
                        requirementId={r.requirement_id}
                        version={detail.latestVersion ?? item.version}
                        canWrite={canWrite && isLatest}
                        fields={r.fields.map((f) => ({ cell: f.cell, label: f.label, value: f.value, changed: f.by && f.at ? `${actorName(f.by, rosterNames)} changed this, ${monthDay(f.at)}` : null, changedBy: f.by ? (f.by === signed.actorId ? "you" : actorName(f.by, rosterNames)) : null }))}
                        set={setFieldAction}
                        takeOff={takeFieldOffAction}
                        putBack={putFieldBackAction}
                      />
                    )}

                    {/* D-423: what the library does not cover, free on every draft; a best guess fills it, for a person to keep. */}
                    {/* Once a guess is written it holds those parts as blanks, so the list goes (D-423). */}
                    {isLatest && !guess && !fromGuess(db, item.ai_run_id) && (
                      <LibraryGap parts={detail.openQuestions}>
                        {canWrite && (noGuess ? <span className="text-meta text-muted-foreground">{noGuess}</span> : <WriteBestGuess rfpId={rfp_id} requirementId={r.requirement_id} cost={guessCost} write={writeBestGuessAction} />)}
                      </LibraryGap>
                    )}
                    {isLatest && guess && <BestGuessBlock rfpId={rfp_id} requirementId={r.requirement_id} guess={guess} me={me} cost={guessCost} canWrite={canWrite} decide={decideRfpChange} write={writeBestGuessAction} />}

                    <AnswerExhibits rfpId={rfp_id} here={r.requirement_id} tied={tiedHere} canWrite={canWrite} />
                    <Checks
                      flags={item.flags}
                      riskScore={item.risk_score}
                      checked={checked}
                      approved={isApprovedStatus(item.status)}
                      checking={
                        checkingNow && (
                          <span role="status" className="inline-flex items-center gap-1 text-meta text-activity">
                            <Spinner className="size-3.5" />
                            Checking now
                          </span>
                        )
                      }
                    />
                    {/* Claims and Confidence are a closer read than Checks: folded under it until opened. */}
                    <details className="group/fold flex flex-col">
                      <summary className="flex w-fit cursor-default list-none items-center gap-1 rounded-xs text-table text-muted-foreground hover:text-foreground focus-visible:focus-ring pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                        Claims and confidence
                        <span aria-hidden className="inline-block transition-transform duration-(--dur-1) ease-out-ui group-open/fold:rotate-90">›</span>
                      </summary>
                      <div className="mt-3 flex flex-col gap-4">
                        <Claims detail={detail} checked={checked} />
                        <Confidence detail={detail} />
                      </div>
                    </details>
                    {/* The open parts are said once, above, beside the act that fills them (D-423). */}
                    <Gaps inferences={item.unsupported_inferences} questions={[]} />
                  </>
                )}
                {/* The next question with no draft: the pinned bar holds it where the bar has room; here when there is no bar or it is narrow. */}
                <NextUndrafted className={item && canWrite ? "hidden @max-xl/col:inline-flex" : undefined} />
              </article>
            </div>

            {item && canWrite && (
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
                chosenTo={chosenTo}
                nextHref={nextHref}
                domains={domains}
                approve={approveAnswer.bind(null, rfp_id)}
                save={saveEdit.bind(null, rfp_id)}
                restore={restoreAnswer.bind(null, rfp_id)}
                restorable={detail.restorable}
                latestApproved={isApprovedStatus(detail.versions[0]?.status)}
                sendBack={sendAnswerBack.bind(null, rfp_id)}
                askExpert={draftQuestion.bind(null, rfp_id)}
                linkQuestion={approveQuestionDispatch.bind(null, rfp_id)}
                withoutExpert={{
                  act: approveWithoutExpert.bind(null, rfp_id),
                  // Signet Lite B5: the questions already sent for this answer and not yet answered.
                  asks: openSentAskNames(db, r.requirement_id),
                }}
                runChecks={runGovernanceChecks}
                checkingNow={checkingNow}
                checked={checked}
                drafterWords={approveView && aiUntouched}
                people={roster}
                createLink={createReviewLink.bind(null, rfp_id, item.response_item_id)}
                extras={{
                  redraft: { cost: perDraft ? `about ${usd(perDraft)}` : null, run: draftOneAnswer },
                  tie: { req: reqOption, others: otherExhibits, questions: questionsOf(db, rfp_id) },
                  graphic: { text: item.response_text },
                  // D-342: not offered when a person sent the answer outside the Word response, unless its words are already left out.
                  ...(canWrite && (!r.question_print || !leavesWord(destinations(db, rfp_id).get(r.requirement_id))) ? { questionWords: { print: r.question_print, set: setQuestionPrintAction } } : {}),
                  ...(takesWord(signed.role) ? { wordHref: `/rfps/${rfp_id}/export/word?requirement=${r.requirement_id}` } : {}),
                }}
              />
            )}
          </div>
        </ActsProvider>
        )}
      </WriteSplit>
    </div>
    </FiguresProvider>
  );
}

/** The count the editor shows and the limit checks read: no formatting marks, no citation markers, no graphics (D-276). */
const answerLength = (text: string) => stripMarkers(plainText(text)).length;

/** D-451: the Draft row's marks as the person sees them, with who chose last and when ("Neil chose this, Nov 10"). */
function sheetMarksView(
  m: { mark: SheetMarksView["mark"]; mark_by: string | null; mark_at: string | null; cost: boolean | null; cost_by: string | null; cost_at: string | null; cost_label: string | null; choices: SheetMarksView["choices"]; suggested: SheetMarksView["suggested"] },
  rosterNames: Parameters<typeof actorName>[1],
): SheetMarksView {
  const latest = [m.mark ? { by: m.mark_by, at: m.mark_at } : null, m.cost !== null ? { by: m.cost_by, at: m.cost_at } : null]
    .filter((x): x is { by: string | null; at: string | null } => !!x?.at)
    .sort((a, b) => b.at!.localeCompare(a.at!))[0];
  return {
    mark: m.mark,
    choices: m.choices,
    cost: m.cost,
    cost_label: m.cost_label,
    suggested: m.suggested,
    chose: latest ? `${latest.by ? actorName(latest.by, rosterNames) : "Someone"} chose this, ${monthDay(latest.at!)}` : null,
  };
}
