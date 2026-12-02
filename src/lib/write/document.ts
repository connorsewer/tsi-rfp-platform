import { questionWords } from "@/lib/write/checkbox-options";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items, response_items } from "@/lib/domain/schema";
import { headingPaths, headingsToWrite, inDocumentOrder, isHeading, levelOf } from "@/lib/extract/outline";
import { headingPrints, printOf } from "@/lib/extract/heading-print";
import type { HeadingPrint } from "@/lib/domain/enums";
import { frozenSourcesForMany } from "@/lib/draft/sources";
import { labelFixer } from "@/lib/rfp/source-label";
import { actorName } from "@/lib/shell/people";
import { encodeFlag } from "@/lib/tsi/governance-map";
import { flagPhrase, unbackedSentences } from "@/lib/write/citations";
import { citedBodies, labelSections, passagesFor, sectionOf } from "./answers";
import { draftDeclines } from "@/lib/draft/draft";
import { holdsByRow } from "@/lib/extract/list-gate";
import { answerNotes, notesContext } from "./answer-notes";
import { declineWords } from "./starts";
import { leadIns, leadInToWrite, type LeadIn } from "./lead-in";
import { sectionStates } from "./sections";
import { coverLookup } from "./owners";
import { chosenExperts } from "./experts";
import { peopleNames } from "@/lib/people/roster";
import { rowNamer } from "@/lib/extract/row-name";
import { rowFiles, type FileRow } from "@/lib/extract/row-file";
import { NO_FILE, NO_FILE_WORDS } from "@/lib/extract/row-filter";
import type { DocumentFile } from "./document-file";

export type NoteTone = "blocked" | "contradicts" | "unbacked";

/** One thing to know about an answer's words, shown in the Document's margin and marked in the text. */
export interface DocumentNote {
  tone: NoteTone;
  /** The flag's name as Answers' checks call it ("Expands promise", "Blocked claim"): one name per flag. */
  label: string;
  phrase: string;
  detail: string;
}

/** A thing to know about the question beyond its words (lib/write/answer-notes.ts), as the margin shows it. */
export interface AboutNote {
  key: string;
  kind: string;
  urgent: boolean;
  text: string;
  href: string;
}

export interface DocumentAnswer {
  kind: "answer";
  requirement_id: string;
  label: string;
  /** D-590: the file its question came from (`rowFiles`), or `NO_FILE`. */
  file: string;
  /** With no headings set in Requirements, its labels' section ("Section 4"), as Answers groups it. The Word file has no such heading. */
  group?: string;
  question: string;
  /** D-342: a writer left the question's words out of the response; As in Word shows only the answer. */
  answer_only: boolean;
  owner_name: string | null;
  mine: boolean;
  status: string | null;
  /** Why drafting stopped on it, when it tried and found nothing to draft from. */
  declined: string | null;
  /** D-196: the file whose requirements list waits on a person's confirm before this question is drafted. */
  held: string | null;
  /** Parsing step 4: it is held for a check of its scanned words, not (only) for the list's confirm. */
  held_words: boolean;
  held_list: boolean;
  /** D-208: the RFP's words between its heading and this question, read only. */
  lead_in: LeadIn[];
  /** The same notes Answers shows under the answer: changed sources, addenda, the buyer, restricted entries, repeats. */
  about: AboutNote[];
  /**
   * Who an expert question about it goes to today, and its subject area: the selection bar's "Ask Ryan". D-537: the
   * expert a person chose, else the subject area's; no name when the choice is a department or no expert.
   */
  expert: { domain: string | null; name: string | null } | null;
  item: {
    response_item_id: string;
    version: number;
    text: string;
    sourceSet: Array<{ content_item_id: string; rank: number }> | null;
    passages: Record<string, string>;
    notes: DocumentNote[];
  } | null;
}

export interface DocumentHeading {
  kind: "heading";
  requirement_id: string;
  level: number;
  text: string;
  /** D-261: how it prints in the Word response. */
  print: HeadingPrint;
}

/** D-221: a row marked Lead-in, the RFP's words as the response carries them, above the first question it introduces. */
export interface DocumentLeadIn {
  kind: "lead_in";
  requirement_id: string;
  label: string | null;
  text: string;
}

/** A top heading and everything under it: the unit a writer hands off ("Mark 3.3 ready"). */
export interface DocumentSection {
  /** The top heading's row, or null for questions that come before any heading. */
  requirement_id: string | null;
  /** The heading's number as the RFP prints it ("3.3"), when it has one. */
  label: string | null;
  title: string | null;
  /** D-261: how its heading prints in the Word response; Draft still groups by it when it doesn't. */
  print: HeadingPrint;
  /** Where its hand-off stands: marked ready, or reopened since. Null until someone marks it. */
  review: SectionReview | null;
  blocks: Array<DocumentHeading | DocumentLeadIn | DocumentAnswer>;
  total: number;
  drafted: number;
  /** The person owns at least one question in it. */
  mine: boolean;
}

export interface SectionReview {
  state: "ready" | "reopened";
  by_name: string;
  at: string;
  reason: string | null;
  /** Reopened by someone other than the writer who marked it: it came back to them. */
  returned: boolean;
  /** While ready: answers with a newer version than the one marked ready. */
  edited: number;
}

/** A sentence no source backs is an amber citation check: Answers names it so. */
const UNBACKED = encodeFlag({ kind: "citation_check", verdict: "amber" }).label;

/** The band is the note's word; a model's score ("(0.18)") means nothing to a writer. */
const withoutScore = (detail: string) => detail.replace(/\s*\(\d*\.\d+\)/g, "");

const TONE_ORDER: Record<NoteTone, number> = { blocked: 0, contradicts: 1, unbacked: 2 };

/**
 * The margin notes for an answer's latest version: blocked claims, then contradicted numbers,
 * then the sentences no source backs. Green and unverified checks say nothing about the words.
 */
export function notesFor(flags: ReadonlyArray<{ kind: string; verdict: string; claim_text: string; detail: string }>): DocumentNote[] {
  const marked: DocumentNote[] = flags
    .filter((f) => f.verdict === "blocked" || f.verdict === "red")
    .map((f) => ({ tone: f.verdict === "blocked" ? ("blocked" as const) : ("contradicts" as const), label: encodeFlag(f).label, phrase: flagPhrase(f), detail: withoutScore(f.detail) }));
  const unbacked = unbackedSentences(flags).map((f) => ({ tone: "unbacked" as const, label: UNBACKED, ...f }));
  return [...marked, ...unbacked].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/**
 * Draft › Document: the proposal as one page, in the order the buyer reads it. Questions sit
 * under the headings set in Requirements; instructions and boilerplate stay off the page, apart from a
 * lead-in shown read only above its question (D-208), and a heading shows only when something is under it.
 * A row marked Lead-in is on the page, once, above the first question it introduces (D-221). `ids`: the person's People row and sign-in id.
 */
export function documentOf(db: Db, rfpId: string, ids: readonly string[]): { sections: DocumentSection[]; files: DocumentFile[] } {
  const isMe = (id: string | null | undefined) => !!id && ids.includes(id);
  const inOrder = inDocumentOrder(db, rfpId);
  const rows = inOrder.filter((r) => isHeading(r) || r.kind === "question");
  const files = questionFiles(db, rows.filter((r) => r.kind === "question"));
  // The outline is walked over every row, as the Word response walks it: a heading with only boilerplate under it
  // isn't "right before" the next, so it doesn't hold it (D-244) and become the section's title.
  const paths = headingPaths(inOrder);
  const printed = printOf(headingPrints(db, rfpId, { rows: inOrder }));
  const latest = new Map<string, typeof response_items.$inferSelect>();
  for (const d of db.select().from(response_items).where(eq(response_items.rfp_id, rfpId)).all()) {
    if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);
  }
  const roster = peopleNames(db);
  const fix = labelFixer(db, rfpId);
  const named = rowNamer(db, rfpId);
  const leads = leadIns(inOrder, fix);
  const states = sectionStates(db, rfpId);
  const declines = draftDeclines(db, rfpId);
  const holding = holdsByRow(db, rfpId);
  const notes = notesContext(db, rfpId, new Map(rows.filter((r) => !isHeading(r)).map((r) => [r.requirement_id, named(r)] as const)));
  const sections: DocumentSection[] = [];
  const written = new Set<string>();
  const leadsWritten = new Set<string>();
  const now = new Date();
  // Each answer's sources, cited passages and subject cover come from a few reads for the page, not a few per answer.
  const drafted = [...latest.values()].filter((d) => d.status !== "not_started" && d.response_text.trim() !== "");
  const frozenOf = frozenSourcesForMany(db, drafted.flatMap((d) => (d.retrieval_snapshot_id ? [d.retrieval_snapshot_id] : [])));
  const bodies = citedBodies(db, drafted.map((d) => d.response_text));
  const coverOf = coverLookup(db, rfpId, now);
  const chosenOf = chosenExperts(db, rfpId);

  // With no headings set, each answer carries its labels' section ("Section 4"), as Answers groups them; the page keeps the file's order.
  const headed = rows.some(isHeading);
  // D-429: a row with no number sits in the section of the row above it.
  const groups = headed ? new Map<string, string>() : labelSections(inOrder, (r) => fix(r.source_label));
  for (const q of rows) {
    if (isHeading(q)) continue;
    const path = paths.get(q.requirement_id) ?? [];
    const top = path[0] ?? null;
    let section = sections.at(-1);
    if (!section || section.requirement_id !== (top?.requirement_id ?? null)) {
      const state = top ? states.get(top.requirement_id) : undefined;
      section = {
        requirement_id: top?.requirement_id ?? null,
        label: top ? (fix(top.source_label) ?? null) : null,
        title: top?.requirement_text ?? null,
        print: top ? printed(top.requirement_id) : "contents",
        review: state
          ? {
              state: state.state,
              by_name: actorName(state.by, roster),
              at: state.at,
              reason: state.reason,
              returned: state.state === "reopened" && !!state.marked_by && state.by !== state.marked_by,
              edited: Object.entries(state.versions).filter(([id, v]) => (latest.get(id)?.version ?? v) > v).length,
            }
          : null,
        blocks: [],
        total: 0,
        drafted: 0,
        mine: false,
      };
      sections.push(section);
    }
    for (const h of headingsToWrite(path, written)) {
      if (h !== top) section.blocks.push({ kind: "heading", requirement_id: h.requirement_id, level: levelOf(h), text: h.requirement_text, print: printed(h.requirement_id) });
    }
    const lead = leadInToWrite(leads, q.requirement_id, leadsWritten);
    if (lead) section.blocks.push({ kind: "lead_in", requirement_id: lead.requirement_id, label: lead.label, text: lead.text });
    const d = latest.get(q.requirement_id);
    const mine = isMe(q.proposed_domain_owner_id) || isMe(d?.edited_by);
    const hasText = !!d && d.status !== "not_started" && d.response_text.trim() !== "";
    const cover = coverOf(q);
    const chosen = chosenOf(q);
    const frozen = hasText && d.retrieval_snapshot_id ? (frozenOf.get(d.retrieval_snapshot_id) ?? null) : null;
    section.blocks.push({
      kind: "answer",
      requirement_id: q.requirement_id,
      label: named(q),
      file: files.of.get(q.requirement_id) ?? NO_FILE,
      ...(headed ? {} : { group: groups.get(q.requirement_id) ?? sectionOf(fix(q.source_label) ?? null) }),
      question: questionWords(q),
      answer_only: q.question_print === false,
      owner_name: q.proposed_domain_owner_id ? actorName(q.proposed_domain_owner_id, roster) : null,
      mine,
      status: d?.status ?? null,
      declined: !hasText && declines.has(q.requirement_id) ? declineWords(declines.get(q.requirement_id)!) : null,
      held: hasText ? null : (holding.get(q.requirement_id)?.file ?? null),
      held_words: hasText ? false : (holding.get(q.requirement_id)?.words ?? false),
      held_list: hasText ? false : (holding.get(q.requirement_id)?.list ?? false),
      lead_in: (leads.get(q.requirement_id) ?? []).filter((l) => !l.marked),
      about: answerNotes(db, notes, { requirement_id: q.requirement_id, item: hasText ? d : null }).map(({ key, kind, urgent, text, href }) => ({ key, kind, urgent, text, href })),
      // A chosen person still on People, as the press asks them (`recipientFor`); else the subject area's, while nobody chose.
      expert: cover || chosen ? { domain: cover?.domain ?? null, name: chosen ? (chosen.kind === "person" && chosen.contact ? chosen.name : null) : (cover?.ask?.name ?? null) } : null,
      item: hasText
        ? {
            response_item_id: d.response_item_id,
            version: d.version,
            text: d.response_text,
            sourceSet: frozen ? frozen.used.map((s) => ({ content_item_id: s.content_item_id, rank: s.rank })) : null,
            passages: passagesFor(db, d.response_text, bodies),
            notes: notesFor(d.governance_flags),
          }
        : null,
    });
    section.total += 1;
    if (hasText) section.drafted += 1;
    if (mine) section.mine = true;
  }
  return { sections, files: files.list };
}

/** D-590: each question's file (`NO_FILE` for none), and the files in the order their first question comes, with their names. */
function questionFiles(db: Db, questions: readonly FileRow[]): { of: Map<string, string>; list: DocumentFile[] } {
  const of = new Map([...rowFiles(db, questions)].map(([id, f]) => [id, f ?? NO_FILE] as const));
  const counts = new Map<string, number>();
  for (const f of of.values()) counts.set(f, (counts.get(f) ?? 0) + 1);
  const ids = [...counts.keys()].filter((f) => f !== NO_FILE);
  const names = new Map(
    ids.length
      ? db.select({ id: package_items.package_item_id, name: package_items.original_filename, display: package_items.normalized_display_name }).from(package_items).where(inArray(package_items.package_item_id, ids)).all().map((f) => [f.id, f.name ?? f.display] as const)
      : [],
  );
  // The rows with no file go last: they are the exceptions, whatever their place.
  const list = [...counts].sort(([a], [b]) => Number(a === NO_FILE) - Number(b === NO_FILE)).map(([id, questions]) => ({ id, name: id === NO_FILE ? NO_FILE_WORDS : (names.get(id) ?? "Other file"), questions }));
  return { of, list };
}
