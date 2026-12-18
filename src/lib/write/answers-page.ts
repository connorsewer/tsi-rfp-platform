import { asksLive } from "@/lib/rfp/deadline-state";
import { closedByApproval } from "@/lib/review/expert-desk";
import { eq } from "drizzle-orm";
import { pendingFor } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { asksWaiting } from "@/lib/draft/autopilot";
import { estimatedDraftCostUsd, latestDraftingJob, requirementsNeedingDraft } from "@/lib/draft/batch";
import { isChecking } from "@/lib/draft/check-answer";
import { consistencyPlan } from "@/lib/draft/consistency";
import { draftDeclines } from "@/lib/draft/draft";
import { notesPlan } from "@/lib/draft/notes";
import { revisedFrom, revisionNotes } from "@/lib/draft/revise";
import { answeredElsewhere, summaryKind } from "@/lib/draft/summary";
import { isJobLive } from "@/lib/extract/jobs";
import { hasReadFiles } from "@/lib/extract/run";
import { checkedVersions } from "@/lib/governance/run";
import { answerReviewsFor } from "@/lib/review/review-links";
import { askRouting } from "@/lib/review/sme";
import { isOverdue, smeView } from "@/lib/review/sme-view";
import { reviewRanks } from "@/lib/review/triage";
import { answerNotes, notesContext } from "./answer-notes";
import { ANSWER_FILTERS, answerDetail, answerRows, filterOf, landingRow, matchesFilter, nextOpenRow, sentBackNote, type AnswerFilter } from "./answers";
import { cleanAnswerIds } from "./clean-approve";
import { contractTermFor } from "./contract-positions";
import { lastTime, reusedFrom } from "./last-time";
import { questionCover } from "./owners";
import { chosenExperts, storedExperts } from "./experts";
import { shownNow } from "@/lib/shell/team-features-on";
import { isUntouchedAi } from "@/lib/draft/authorship";
import { holdsByRow } from "@/lib/extract/list-gate";

/** What the address asks Answers for: `?filter=`, `?requirement=`, `?q=`, `?version=`. */
export interface AnswersQuery {
  filter?: string;
  requirement?: string;
  q?: string;
  version?: string;
}

/**
 * What Draft › Answers shows, and Review › To approve, which opens it on
 * the answers waiting for approval (`defaultFilter`): the page renders it, and Ask reads it through
 * their views. The list with its run and notes state, and the selected question with its answer
 * and everything said about it. Null when the RFP doesn't exist; `empty` when it has no questions
 * yet. Read-only: the page sets the reworded-repeat search going itself (D-124).
 */
export async function answersPage(db: Db, rfp_id: string, viewer: { personId: string; actorId: string }, query: AnswersQuery, defaultFilter: AnswerFilter, now = new Date()) {
  const rfp = db.select({ questions_deadline: rfp_opportunities.questions_deadline, lifecycle_state: rfp_opportunities.lifecycle_state, submission_deadline: rfp_opportunities.submission_deadline, submission_timezone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const rows = answerRows(db, rfp_id, [viewer.personId, viewer.actorId], reviewRanks(db, rfp_id));
  // Questions come from Requirements, read from the package's files (D-151).
  if (rows.length === 0) return { empty: true as const, hasReadFiles: hasReadFiles(db, rfp_id) };

  const filter = (ANSWER_FILTERS as readonly string[]).includes(query.filter ?? "") ? (query.filter as AnswerFilter) : defaultFilter;
  const selectedId = rows.find((r) => r.requirement_id === query.requirement)?.requirement_id ?? landingRow(rows, filter, query.q)!.requirement_id;
  // A filter with nothing in it says so instead of showing an answer from outside it.
  const emptyFilter = filter !== "all" && !query.requirement && !rows.some((r) => matchesFilter(r, filter, query.q));
  const toDraft = rows.filter((r) => filterOf(r) === "todraft").length;
  // Approving moves on to the next answer in the filter that still needs a read.
  const next = nextOpenRow(rows, selectedId, filter, query.q);
  const detail = answerDetail(db, rfp_id, selectedId, query.version)!;
  const item = detail.item;
  // Read once, used by Checks and Claims.
  const checked = item ? checkedVersions(db, [item.response_item_id]).has(item.response_item_id) : false;

  // The queue a run drafts, and the questions the library already couldn't answer.
  const remaining = requirementsNeedingDraft(db, rfp_id).length;
  // D-196: the questions without a draft that wait on a person's confirm of their file's list.
  const holding = holdsByRow(db, rfp_id);
  const waitingRows = rows.filter((r) => filterOf(r) === "todraft" && holding.has(r.requirement_id));
  const byWords = waitingRows.filter((r) => holding.get(r.requirement_id)!.words && !holding.get(r.requirement_id)!.list);
  const byList = waitingRows.filter((r) => holding.get(r.requirement_id)!.list);
  const both = byList.filter((r) => holding.get(r.requirement_id)!.words);
  // Parsing step 4: the questions that wait on scanned words are counted apart, so the line says what a person checks.
  const held = {
    count: waitingRows.length,
    files: [...new Set(byList.map((r) => holding.get(r.requirement_id)!.file))],
    words: byWords.length,
    both: both.length,
    selected: holding.get(selectedId)?.file ?? null,
    selected_words: holding.get(selectedId)?.words ?? false,
    selected_list: holding.get(selectedId)?.list ?? false,
  };
  const clean = cleanAnswerIds(db, rfp_id).length;
  const declines = draftDeclines(db, rfp_id);
  const perDraft = await estimatedDraftCostUsd(db, rfp_id);
  const draftingNotes = notesPlan(db, rfp_id);
  const consistency = consistencyPlan(db, rfp_id);
  const job = latestDraftingJob(db, rfp_id);
  const drafting = isJobLive(job);
  // Checks after a draft, an edit or Run checks go on in the background; re-read until they land.
  const checkingNow = item ? isChecking(db, item.response_item_id) : false;
  // The sheet says who a question goes to before it is drafted.
  const { domains, askTo, chosenTo } = askRouting(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const unassigned = rows.filter((row) => !row.owner_id).length;
  // Expert questions first drafts wrote where the library covers a question only in part.
  const waiting = drafting ? 0 : asksWaiting(db, job);
  const last = lastTime(db, rfp_id);
  const reused = item ? reusedFrom(db, item.response_item_id) : null;

  const r = detail.requirement;
  const cover = questionCover(db, { rfp_id, category: r.category, requirement_text: r.text }, now);
  // D-537: the expert a person chose shows in place of the subject area's people, never under them.
  const [stored] = storedExperts(db, [r.requirement_id]);
  const chosen = stored ? chosenExperts(db, rfp_id)({ category: r.category, requirement_text: r.text, ...stored }) : null;
  // A question drafting already declined says so, with the saved reason.
  const decline = item ? undefined : declines.get(r.requirement_id);
  const sentBack = item?.status === "needs_source" ? sentBackNote(db, item.response_item_id) : null;
  // D-115: what asks the latest version to change, and whether it is itself a revision.
  const isLatest = !!item && item.version === detail.latestVersion;
  const revisionAsks = isLatest ? revisionNotes(db, r.requirement_id) : [];
  const revision = item && isLatest ? revisedFrom(db, item.response_item_id) : null;
  // The expert questions on this question, and what came back.
  const live = asksLive(rfp, now);
  // Signet Lite B5: a question closed by "Approve without expert input" stays on the list, saying it is no longer needed and why.
  const closed = closedByApproval(db, rfp_id);
  const asks = smeView(db, rfp_id)
    .filter((q) => q.requirement_id === r.requirement_id && (q.status !== "withdrawn" || closed.has(q.id)))
    .map((q) => ({ ...q, overdue: q.status !== "withdrawn" && isOverdue(q, now, live), closed: q.status === "withdrawn" ? (closed.get(q.id) ?? null) : null }));
  // A review link's verdict belongs under the question too, so a send-back isn't only in Reviewer packets.
  const reviews = answerReviewsFor(db, r.requirement_id, now);
  const questionsDue = rfp.questions_deadline;
  // D-636: a buyer question lives on Buyer Q&A, so it is not offered while that page is hidden (D-619).
  const canAskBuyer = shownNow(`/rfps/${rfp_id}/qa`) !== null && (!questionsDue || new Date(questionsDue).getTime() > now.getTime());
  const term = contractTermFor(db, rfp_id, r.requirement_id);
  const labelOf = new Map(rows.map((row) => [row.requirement_id, row.label] as const));
  // D-127: an executive summary or cover letter is drafted from the rest of the bid.
  const summaryAsk = summaryKind({ requirement_text: r.text, source_label: r.label });
  const summary = summaryAsk ? { kind: summaryAsk, answers: answeredElsewhere(db, rfp_id, r.requirement_id) } : null;
  // The notes about this question, as the Document's margin reads them.
  const notes = answerNotes(db, notesContext(db, rfp_id, labelOf), { requirement_id: r.requirement_id, item });
  const pendingChanges = pendingFor(db, rfp_id).length;
  // The open version is the latest and its words are still the drafter's.
  const aiUntouched = item ? isUntouchedAi(db, item.response_item_id) : false;

  return {
    empty: false as const,
    rows,
    filter,
    selectedId,
    emptyFilter,
    toDraft,
    next,
    detail,
    checked,
    remaining,
    held,
    clean,
    declines,
    perDraft,
    draftingNotes,
    consistency,
    job,
    drafting,
    checkingNow,
    domains,
    askTo,
    chosenTo,
    roster,
    unassigned,
    waiting,
    last,
    reused,
    cover,
    chosen,
    decline,
    sentBack,
    isLatest,
    revisionAsks,
    revision,
    asks,
    reviews,
    questionsDue,
    canAskBuyer,
    term,
    labelOf,
    summary,
    notes,
    pendingChanges,
    aiUntouched,
  };
}
