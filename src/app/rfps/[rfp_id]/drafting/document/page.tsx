import { Poppins } from "next/font/google";
import { eq } from "drizzle-orm";
import { DocumentView } from "@/components/write/document-view";
import { FiguresProvider } from "@/components/exhibits/answer-figure";
import { figuresOf } from "@/lib/exhibits/read";
import { libraryScopeLine } from "@/lib/draft/library-scope";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { proposalSettings } from "@/lib/export/proposal/build";
import { TEMPLATES } from "@/lib/export/proposal/templates";
import { documentFormat } from "@/lib/response/format";
import { shownMe as signedIn } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { documentOf } from "@/lib/write/document";
import { writerBrief } from "@/lib/write/brief";
import { estimatedDraftCostUsd, latestDraftingJob, requirementsNeedingDraft } from "@/lib/draft/batch";
import { isJobLive } from "@/lib/extract/jobs";
import { usd } from "@/lib/format/money";
import { SelectionBar, type AnswerExperts } from "@/components/write/selection-bar";
import { askOn } from "@/lib/ask/flag";
import { askRouting } from "@/lib/review/sme";
import { acceptApproveRfpChange, approveCleanAnswersAction, decideRfpChange, draftRemainingAnswers, placeChangeAction, placeFactAction, redoRfpChange, reviseAnswer, undoRevision, writeBestGuessAction } from "../actions";
import { pendingFor } from "@/lib/changes/proposed";
import { changeRows, type ChangeRow } from "@/lib/export/changes-view";
import { answerMarks } from "@/lib/write/answer-marks";
import { needsOrder, nextOpen, SHOW_FILTERS, type ShowFilter } from "@/lib/write/answer-mark";
import type { DocumentAnswer } from "@/lib/write/document";
import { FocusCard } from "@/components/write/focus-card";
import { guessView } from "@/lib/write/best-guess-view";
import type { GuessView } from "@/lib/write/best-guess-view";
import { uploadEditedCopy } from "../../export/actions";
import { WordDesk, type WordScopeOption } from "@/components/write/word-desk";
import type { SectionOut } from "@/components/write/document-view";
import { outWith, scopeIds, sectionKey, sectionsOut, wordDeskOn, wordNotes } from "@/lib/write/word-out";
import { sectionName } from "@/lib/write/section-name";
import { monthDayTime } from "@/lib/format/date";
import { approveQuestionDispatch, draftQuestion, saveEdit } from "../../review/actions";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { commentPeople, threadsByQuestion } from "@/lib/comments/comments";
import { placementState } from "@/lib/export/compliance-suggest";
import { suggestPlacementsAction } from "../../submission/actions";
import { chosenFile } from "@/lib/write/document-file";

/** The brand templates' face (assets/proposal-templates, all Poppins), for "As in Word". */
// D-653: the Style Template's weights (Medium, SemiBold, bold, Black) and italic.
const poppins = Poppins({ variable: "--font-print", subsets: ["latin"], weight: ["400", "500", "600", "700", "900"], style: ["normal", "italic"], display: "swap" });

export const metadata = { title: "Document · Signet" };
export const dynamic = "force-dynamic";

/**
 * Draft › Document. The proposal as one page in the order the buyer reads it: each answer
 * under its heading, in the reading face, with what to know about its words in the margin.
 * Writing it happens on Answers; this is where a writer reads flow, repetition and voice, and
 * hands a section to review ("Mark 3.3 ready"). Selecting words in an answer brings up the
 * selection bar (W2 part 3) for anyone who can write.
 */
export default async function DocumentPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/drafting/document">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const canWrite = await seesRfpEdits(db, rfp_id);
  const rfp = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const signed = await signedIn();
  const { sections, files } = documentOf(db, rfp_id, [signed.personId, signed.actorId]);
  const perDraft = await estimatedDraftCostUsd(db, rfp_id);
  const template = TEMPLATES[proposalSettings(db, rfp_id).settings.template];
  const cost = perDraft ? `about ${usd(perDraft)}` : null;
  // D-204: the threads on each answer, for the margin.
  const threads = Object.fromEntries(threadsByQuestion(db, rfp_id, [signed.personId, signed.actorId]));
  const remaining = canWrite ? requirementsNeedingDraft(db, rfp_id).length : 0;
  // D-522: one read gives each answer's mark and the clean count.
  const marked = answerMarks(db, rfp_id);
  // Design, 14 Nov: a Best guess row shows Signet's words to read and keep. Read only for the rows that carry the mark.
  const now = new Date();
  const guesses: Record<string, GuessView> = {};
  for (const s of sections) for (const b of s.blocks) if (b.kind === "answer" && marked.marks.get(b.requirement_id) === "best_guess") {
    const g = guessView(db, b.requirement_id, b.item?.version ?? null, now);
    if (g) guesses[b.requirement_id] = g;
  }
  // A Change waiting row shows the change's old and new words, decided with the changes page's own acts. Read only for the rows with that mark.
  const changes: Record<string, ChangeRow[]> = {};
  if (canWrite) {
    const waiting = pendingFor(db, rfp_id).filter((c) => c.target_type === "response_item" && marked.marks.get(c.target_id) === "proposed_change");
    const target = new Map(waiting.map((c) => [c.proposed_change_id, c.target_id]));
    for (const row of changeRows(db, waiting)) (changes[target.get(row.change_id)!] ??= []).push(row);
  }
  // D-658: Needs you opens on the first answer that needs a person, or the one a link (?a=) names.
  const query = (await searchParams) as Record<string, string | undefined>;
  const running = isJobLive(latestDraftingJob(db, rfp_id));
  const answers = sections.flatMap((s) => s.blocks).filter((b): b is DocumentAnswer => b.kind === "answer");
  // D-590: with one file shown, Needs you walks that file's answers only.
  const file = chosenFile(files, query.file);
  const shown = file ? answers.filter((b) => b.file === file) : answers;
  const order = needsOrder(shown, marked.marks, { mineFirst: signed.role === "writer", running });
  const show: ShowFilter = SHOW_FILTERS.includes(query.show as ShowFilter) ? (query.show as ShowFilter) : order.length ? "needs" : "all";
  const focusId = shown.find((b) => b.requirement_id === query.a)?.requirement_id ?? (show === "needs" ? (order[0] ?? null) : null);
  const focusAnswer = focusId ? answers.find((b) => b.requirement_id === focusId)! : null;
  const hrefTo = (id: string | null) => (id ? `/rfps/${rfp_id}/drafting/document?a=${encodeURIComponent(id)}${file ? `&file=${encodeURIComponent(file)}` : ""}` : null);
  const focus = focusAnswer ? (
    <FocusCard
      db={db}
      rfpId={rfp_id}
      a={focusAnswer}
      mark={marked.marks.get(focusAnswer.requirement_id)}
      position={order.indexOf(focusAnswer.requirement_id) + 1 || null}
      total={order.length}
      nextHref={hrefTo(nextOpen(order, focusAnswer.requirement_id))}
      running={running}
      canWrite={canWrite}
      me={signed.name}
      role={signed.role}
      perDraft={perDraft}
      guess={canWrite ? (guesses[focusAnswer.requirement_id] ?? null) : null}
      changes={changes[focusAnswer.requirement_id] ?? []}
    />
  ) : null;
  return (
    <FiguresProvider rfpId={rfp_id} figures={figuresOf(db, rfp_id)}>
    <div className={poppins.variable}>
      <DocumentView
        rfpId={rfp_id}
        sections={sections}
        files={files}
        template={template.brand}
        paperFormat={paperFormat(documentFormat(db, rfp_id).format)}
        canWrite={canWrite}
        draftCost={cost}
        mineFirst={signed.role === "writer"}
        brief={writerBrief(db, rfp_id)}
        save={canWrite ? saveEdit.bind(null, rfp_id) : undefined}
        threads={threads}
        me={signed.name}
        people={canWrite ? commentPeople(db, [signed.personId, signed.actorId]) : []}
        marks={Object.fromEntries(marked.marks)}
        needs={{ show, order, focusId, focus, running }}
        guesses={canWrite ? { views: guesses, me: signed.name, cost: perDraft ? `About ${usd(perDraft)}.` : null, decide: decideRfpChange, write: writeBestGuessAction } : null}
        changes={canWrite ? { rows: changes, decide: decideRfpChange.bind(null, rfp_id), acceptApprove: acceptApproveRfpChange.bind(null, rfp_id), redo: redoRfpChange.bind(null, rfp_id), place: placeChangeAction.bind(null, rfp_id), placeFact: placeFactAction.bind(null, rfp_id) } : null}
        approve={canWrite ? { clean: marked.clean, run: approveCleanAnswersAction } : null}
        instructions={canWrite ? { state: placementState(db, rfp_id), check: suggestPlacementsAction } : null}
        draftAll={canWrite ? { remaining, cost: perDraft && remaining ? `about ${usd(perDraft * remaining)}` : null, running: isJobLive(latestDraftingJob(db, rfp_id)), run: draftRemainingAnswers, scope: libraryScopeLine(db, rfp_id) } : null}
        {...(canWrite && wordDeskOn() ? desk(rfp_id, sections, [signed.personId, signed.actorId]) : {})}
      />
      {canWrite && <Bar rfpId={rfp_id} sections={sections} cost={cost} />}
    </div>
    </FiguresProvider>
  );
}

/** D-575: the paper draws in the response document's font and smallest size, as its Word file prints. */
const paperFormat = ({ font, size_pt }: { font: string | null; size_pt: number | null }) => ({ font, size_pt });

/** The selection bar, with who each answer's expert questions go to (as Answers' Ask an expert sheet says). */
function Bar({ rfpId, sections, cost }: { rfpId: string; sections: ReturnType<typeof documentOf>["sections"]; cost: string | null }) {
  const db = getDb();
  const experts: AnswerExperts = {};
  for (const s of sections) for (const b of s.blocks) if (b.kind === "answer" && b.item) experts[b.requirement_id] = b.expert;
  const { domains, askTo, chosenTo } = askRouting(db, rfpId);
  return <SelectionBar rfpId={rfpId} ask={askOn()} cost={cost} experts={experts} revise={reviseAnswer} undo={undoRevision} domains={domains} askTo={askTo} chosenTo={chosenTo} draft={draftQuestion.bind(null, rfpId)} link={approveQuestionDispatch.bind(null, rfpId)} />;
}

/** "1, 2 and 5". */
const listed = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** Writer view W3: the Word buttons, and which sections are out in Word with whom. */
function desk(rfpId: string, sections: ReturnType<typeof documentOf>["sections"], me: string[]) {
  const option = (key: string, label: string, ids: string[]): WordScopeOption => ({ key, label, ids, count: ids.length });
  const named = sections.filter((s) => scopeIds([s], { kind: "all" }).length);
  const mineIds = scopeIds(sections, { kind: "mine" });
  const mine = named.filter((s) => s.mine);
  const all = scopeIds(sections, { kind: "all" });
  const out: Record<string, SectionOut> = {};
  for (const [key, o] of Object.entries(sectionsOut(sections, outWith(getDb(), rfpId)))) out[key] = { name: o.name, mine: me.includes(o.actor_id), since: monthDayTime(o.at) };
  return {
    out,
    desk: (
      <WordDesk
        rfpId={rfpId}
        // Taking every section that's mine is the whole draft for a writer who owns it all: offer that once.
        mine={mineIds.length && mineIds.length < all.length ? option("mine", listed(mine.map((s) => s.label ?? sectionName(s))), mineIds) : null}
        sections={named.map((s) => option(sectionKey(s), [s.label, s.title ?? "Opening questions"].filter(Boolean).join(" "), scopeIds([s], { kind: "all" })))}
        // No ids is every question: the URL stays short for the whole draft.
        all={{ key: "all", label: "The whole draft", ids: [], count: all.length }}
        notes={wordNotes(sections).size}
        upload={uploadEditedCopy.bind(null, rfpId)}
      />
    ),
  };
}
