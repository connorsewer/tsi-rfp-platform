import { eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import { chainStatus } from "@/lib/chain/status";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import { firstDraftsTakenBack } from "@/lib/draft/take-back";
import { draftingRefusal } from "@/lib/draft/draft";
import { listStates, type FileListState } from "@/lib/extract/list-confirm";
import { unsureOf } from "@/lib/extract/read-scope";
import { askLine, groupByExpert } from "@/lib/review/by-expert";
import { smeView } from "@/lib/review/sme-view";
import { asksLive, deadlineState } from "@/lib/rfp/deadline-state";
import type { RfpFrame } from "@/lib/rfp/frame";
import { closedHow } from "@/lib/rfp/state-words";
import { teamViewer } from "@/lib/today/viewer";
import { answerMarks, type AnswerMark } from "@/lib/write/answer-marks";
import { count, plural } from "@/lib/format/count";
import { isBackground } from "@/lib/ingest/file-roles";
import { isReplaced, replacedIds } from "@/lib/ingest/replaces-names";
import { fileReturns } from "./file-returns";

/**
 * D-531: Signet Lite's Start page. One read that composes facts other pages own into "where do I start": one sentence
 * and one button, the answer line, three tiles and the files. Every count comes from its owner's function (the Draft
 * page's marks, the Sign-off page's groups, the file lists' reads), so Start never disagrees with the page it links to.
 * The page renders this; Ask reads the same function. A read: no writes, no model call.
 */

export type LeadState = "closed" | "taken_back" | "running" | "reading" | "waiting_decision" | "ready" | "no_files" | "not_drafted" | "your_move";

export interface StartLead {
  state: LeadState;
  title: string;
  line: string | null;
  /** The page's one primary: a link, or the put-back act. */
  primary: { label: string; href: string } | { label: string; act: "put_back" } | null;
  /** A quiet second link. */
  second: { label: string; href: string } | null;
}

export interface StartFile {
  id: string;
  name: string;
  pages: number | null;
  /** "Read twice, agrees", "Read twice, 2 rows unsure", "Read once", "Reading", "Not read for questions". */
  read: string;
  /** What goes back to the buyer, or null when the facts do not settle it. */
  back: string | null;
  /** A background file (D-524), for Add files' "replaces" choice. */
  background: boolean;
}

export interface StartPage {
  rfp_id: string;
  due_at: string | null;
  due_zone: string | null;
  left: string | null;
  owner: string | null;
  lead: StartLead;
  /** "83 of 83 questions have an answer. 61 are clean from the library, ..." or null with no questions. */
  answers: string | null;
  /** Rows Signet is unsure of on the Plan page: two reads differ, or scanned words nobody checked. */
  unsure: number;
  tiles: {
    approved: { done: number; total: number; clean: number };
    signoff: { line: string; asks: number; answered: number } | null;
    decision: { word: string; owner: string | null };
  };
  files: StartFile[];
}

/** The facts the lead is chosen from. */
export interface LeadFacts {
  closed: string | null;
  takenBack: boolean;
  drafting: string | null;
  reading: string | null;
  refusal: string | null;
  files: number;
  questions: number;
  drafted: number;
}

const DRAFT = (id: string) => `/rfps/${id}/drafting/document`;

/** The one lead, first that holds wins. Pure, so each state has its own test. */
export function startLead(rfp_id: string, f: LeadFacts): StartLead {
  const open = { label: "Open the draft", href: DRAFT(rfp_id) };
  if (f.closed) return { state: "closed", title: `This RFP is closed: ${f.closed.toLowerCase()}.`, line: null, primary: null, second: { label: "Open the draft", href: DRAFT(rfp_id) } };
  if (f.takenBack) return { state: "taken_back", title: "The first drafts were taken back.", line: "Put them back, or draft from the Draft page.", primary: { label: "Put back the first drafts", act: "put_back" }, second: open };
  if (f.drafting) return { state: "running", title: "Signet is writing the first draft.", line: f.drafting, primary: open, second: null };
  if (f.reading) return { state: "reading", title: "Signet is reading the files.", line: f.reading, primary: null, second: null };
  if (f.files === 0) return { state: "no_files", title: "Add the RFP's files to start.", line: "Signet reads them and writes the first draft.", primary: null, second: null };
  if (f.refusal && f.drafted === 0) return { state: "waiting_decision", title: "Drafting starts when someone decides to pursue.", line: null, primary: { label: "Open Go or no-go", href: `/rfps/${rfp_id}/decision` }, second: null };
  if (f.drafted > 0) return { state: "ready", title: f.drafted === f.questions ? "The first draft is ready to read." : "Part of the first draft is ready to read.", line: null, primary: open, second: null };
  return { state: "not_drafted", title: "No answers are drafted yet.", line: null, primary: open, second: null };
}

/** D-636 (E-50): the person's next step, the header chip's, leads Start as it leads the Overview; the page's own lead link stays second. */
export function leadWithMove(lead: StartLead, move: { title: string; href: string; where: string | null } | null): StartLead {
  if (!move || lead.state === "closed" || lead.state === "taken_back") return lead;
  const second = lead.primary && "href" in lead.primary ? lead.primary : lead.second;
  const label = move.where ? `Open ${move.where}` : move.href.startsWith("/today") ? "Open on Today" : "Open it";
  return { state: "your_move", title: move.title, line: lead.state === "running" || lead.state === "reading" ? lead.line : null, primary: { label, href: move.href }, second };
}

/** "Read twice, agrees" only when the second read reached every row and the two reads agree. */
export function readWords(s: FileListState | undefined, reading: boolean): string {
  if (!s) return reading ? "Reading" : "Not read for questions";
  if (!s.complete || s.read_once > 0) return "Read once";
  const unsure = unsureOf(s);
  return unsure > 0 ? `Read twice, ${count(unsure, "row")} unsure` : "Read twice, agrees";
}

/** How many answers carry each mark: the Draft page's own marks, so Start and Draft count the same. */
export function markTally(marks: ReadonlyMap<string, AnswerMark>): Record<AnswerMark, number> {
  const t: Record<AnswerMark, number> = { not_drafted: 0, to_confirm: 0, question_changed: 0, proposed_change: 0, best_guess: 0, to_read: 0, clean: 0, approved: 0 };
  for (const m of marks.values()) t[m]++;
  return t;
}

/**
 * The answer line, in the Draft page's own mark words (MARK_WORDS), so Start and Draft count the same. Approved answers
 * are the first tile, so they are not repeated here: approved plus the parts make the answered count. Zero parts are left out.
 */
export function answerLine(t: Record<AnswerMark, number>): string | null {
  const all = Object.values(t).reduce((s, n) => s + n, 0);
  if (all === 0) return null;
  const answered = all - t.not_drafted;
  const is = (n: number) => plural(n, "is", "are");
  const has = (n: number) => plural(n, "has", "have");
  const parts = [
    t.clean > 0 && `${t.clean} ${is(t.clean)} clean from the library`,
    t.best_guess > 0 && `${t.best_guess} ${is(t.best_guess)} ${plural(t.best_guess, "a best guess", "best guesses")}`,
    t.to_confirm > 0 && `${t.to_confirm} ${has(t.to_confirm)} a blank to confirm`,
    t.to_read > 0 && `${t.to_read} ${has(t.to_read)} a library answer to read`,
    t.proposed_change > 0 && `${t.proposed_change} ${has(t.proposed_change)} a change waiting`,
    t.question_changed > 0 && `${t.question_changed} ${has(t.question_changed)} a changed question`,
  ].filter((p): p is string => !!p);
  if (!answered) return all === 1 ? "The one question is not drafted yet." : `None of the ${all} questions is drafted yet.`;
  const left = all - answered;
  const head = left ? `${count(left, "question")} ${is(left)} not drafted yet.` : "Every question is drafted.";
  if (!parts.length) return head;
  return `${head} ${left ? "Of those drafted, " : ""}${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]}.`;
}

export function startPage(db: Db, frame: RfpFrame, now: Date = new Date()): StartPage {
  const { rfp } = frame;
  const rfp_id = rfp.rfp_id;
  const roster = new Map(frame.roster.map((p) => [p.person_id, p.name] as const));
  const owner = rfp.opportunity_owner_id ? (roster.get(rfp.opportunity_owner_id) ?? null) : null;
  const status = chainStatus(db, rfp_id, teamViewer(), now);
  const reading = status.running && ["inventory", "extraction", "reread"].includes(status.running.kind) ? status.running.message : null;
  // The buyer's current copy of each file: a replaced file is not listed (D-524).
  const all = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const replaced = replacedIds(all);
  const items = all.filter((i) => !isReplaced(i, replaced));
  const states = new Map(listStates(db, rfp_id).map((s) => [s.package_item_id, s] as const));
  const back = fileReturns(db, rfp_id);
  const { marks, clean } = answerMarks(db, rfp_id);
  const tally = markTally(marks);
  const groups = groupByExpert(smeView(db, rfp_id), now, asksLive(rfp, now));
  const asks = groups.reduce((s, g) => s + g.asks, 0);
  const due = deadlineState(rfp.submission_deadline, rfp.submission_timezone, now);
  return {
    rfp_id,
    due_at: rfp.submission_deadline,
    due_zone: rfp.submission_timezone,
    left: due?.words ?? null,
    owner,
    lead: startLead(rfp_id, {
      closed: closedHow(rfp.lifecycle_state),
      takenBack: firstDraftsTakenBack(db, rfp_id),
      drafting: status.drafting,
      reading,
      refusal: draftingRefusal(db, rfp_id, now),
      files: items.length,
      questions: frame.facts.questions,
      drafted: frame.facts.drafted,
    }),
    answers: answerLine(tally),
    unsure: [...states.values()].reduce((s, f) => s + unsureOf(f), 0),
    tiles: {
      approved: { done: tally.approved, total: marks.size, clean },
      signoff: asks ? { line: askLine(groups), asks, answered: groups.reduce((s, g) => s + g.answered, 0) } : null,
      decision: { word: frame.decision ? (frame.decision.decision === "pursue" ? "Pursue" : frame.decision.decision === "no_pursue" ? "No pursue" : "Pursue with conditions") : "Not decided", owner },
    },
    files: items
      .map((i) => ({ id: i.package_item_id, name: i.original_filename ?? i.normalized_display_name, pages: i.page_count, read: readWords(states.get(i.package_item_id), !!reading), back: back.get(i.package_item_id) ?? null, background: isBackground(i) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
