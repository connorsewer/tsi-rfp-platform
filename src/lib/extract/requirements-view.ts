import { openProposalsByGate, proposable } from "@/lib/facts/propose";
import { removedRows, type RemovedRowView } from "./removed-rows";
import { madeByPerson } from "./gate-mark";
import { carriedKind, lessonsHeld, taughtLines } from "./learned";
import { readableLocator } from "@/lib/decide/decision-view";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { departments, document_passages, expert_documents, package_items, required_artifacts, requirement_gates, requirement_reads, requirements, sme_questions, source_references } from "@/lib/domain/schema";
import { artifactLibraryStates, type AttachedDoc } from "@/lib/library/artifact-match";
import { personnelStates, type PersonnelState } from "@/lib/library/key-personnel";
import { actorName } from "@/lib/shell/people";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { questionExperts, type QuestionExpert } from "@/lib/write/experts";
import { latestCoverage, type CoverageLevel } from "@/lib/library/coverage";
import { isJobLive } from "@/lib/extract/jobs";
import { DOUBTFUL_UNDER } from "@/lib/ingest/passages/scan-bands";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { passageCoverage } from "@/lib/ingest/passages/store";
import { lostWords } from "@/lib/text/lost-letters";
import { textOpenRows } from "./text-check";
import { latestStepJob } from "@/lib/chain/steps";
import { headingPathLine, headingPaths, inDocumentOrder, isHeading, levelOf, REMOVED_STATUS } from "./outline";
import { fileOfRows, listStates } from "./list-confirm";
import { twinsOfRows } from "./answer-cell-twins";
import type { RequiredFormKind, RequiredFormTiming } from "./listed-forms";
import { checkedRows } from "./checked";
import { splits } from "@/lib/log/timed";
import { wordsChanged, type WordsChange } from "./words-changed";

/**
 * WO-UI-23 Package › Requirements. One read for the table, the gate sheet and the artifacts,
 * shaped for the client so the page can filter and open rows without another round trip.
 */

export interface CitationRef {
  id: string;
  package_item_id: string;
  locator: string;
  /** "Appendix E Response Form Final.xlsx · Sheet 1, row 14". */
  label: string;
  excerpt: string | null;
}

export interface GateView {
  gate_id: string;
  category: string;
  classification: string;
  rationale: string;
  confidence: number;
  disposition: string;
  /** Who decided it, as the page says it: one person, or every expert asked when their "meets" passed it (D-448). */
  decided_by: string | null;
  /** D-448: who decided it, one by one; a department asked as a whole is a department, never a first name. */
  deciders: Array<{ name: string; department: boolean }>;
  /** D-448: a pass every expert asked recorded, not a person on the gate form. */
  by_experts: boolean;
  decided_at: string | null;
  notes: string | null;
  citations: CitationRef[];
  /** D-194 3e: unmet for lack of TSI evidence, so a person can propose the fact. */
  proposable: boolean;
  /** The fact proposed on this gate while it waits on a super admin; null when none is waiting. */
  proposed: { statement: string; by: string; at: string } | null;
  /** D-209: the person who made it a gate, when a person did, and how: from the row, or by routing an instruction. */
  made_by: { name: string; at: string; via: "row" | "owner" } | null;
  /** D-209: a gate a person made and nobody has decided can be taken off. */
  removable: boolean;
  /** D-235: the experts asked about this row, oldest first: out on their link, or what they answered. */
  experts: GateExpert[];
  /** D-455: an expert said it is not theirs and nobody said TSI meets it since; it waits for the person who sent it. */
  redirected: boolean;
  /** D-402: a "Select one" group made one gate: every choice, this row first; null on any other gate. */
  choices: Array<{ name: string; text: string }> | null;
  /** D-402: experts who named different choices, each choice in the RFP's words with who named it; empty unless they differ. */
  split: Array<{ choice: string; names: string[] }>;
  /** D-402: on a gate recorded Not a gate because it is a choice in another, that gate's row. */
  choice_of: { id: string; name: string } | null;
  /** D-402: the choice the experts named, in the RFP's words, once the gate passed on it. */
  chosen: string | null;
  /** D-578: the headings the row sits under, as the expert reads them above the gate; null when none. */
  under: string | null;
  /**
   * D-584: the group a person chose for the gate (a department on People), kept by name even once archived; null when
   * nobody chose, and every screen then shows Signet's suggestion (`suggestedGroup`), marked suggested.
   */
  group: { department_id: string; key: string | null; name: string; archived: boolean; by: string | null; at: string | null } | null;
  /** D-584: Signet's own words for why it suggested the gate ("insurance coverage obligation"), shown as a reason, never as a category; null on a gate a person made. */
  signet_reason: string | null;
}

export interface GateExpert {
  person_id: string;
  name: string;
  status: "out" | "answered";
  due_at: string | null;
  answered_at: string | null;
  answer: string | null;
  /** D-271: their own "meets" or "can't as written"; null until they say. */
  verdict: Verdict | null;
  /** Asked on this row, or confirming the whole section it sits in. */
  via: "row" | "section";
  /** D-409: a department asked as a whole, by its id; then `name` is the department's name. */
  department_id?: string;
}

/** D-342: whether a question's words are included above its answer in the Word response. */
export interface QuestionWordsView {
  print: boolean;
  by: string | null;
  at: string | null;
  /** The heading the answer is under, when the words are left out. */
  heading: string | null;
}

export interface RequirementView {
  id: string;
  label: string;
  /** The label as stored, for the edit form; null when the row shows its ordinal. */
  source_label: string | null;
  text: string;
  kind: string;
  /** D-174: 1-3 on a heading, null on anything else. */
  heading_level: number | null;
  mandatory: string;
  response: string;
  category: string;
  character_limit: number | null;
  /** D-209: the rest of the reader's details, for the Correct form. */
  page_limit: number | null;
  evaluation_weight: number | null;
  answer_slot: { sheet: string; cell: string } | null;
  slot: string | null;
  /** D-243: where a heading's or question's answer goes, and whether a person placed it; null on any other row. */
  goes: Destination | null;
  /** D-261: on a heading, how it prints in the Word response; null on any other row. */
  prints: HeadingPrintView | null;
  /** D-342: on a question, whether its words are in the response, who left them out, and the heading its answer sits under. Null on any other row. */
  question_words: QuestionWordsView | null;
  parent_label: string | null;
  citations: CitationRef[];
  gate: GateView | null;
  /**
   * D-205: a question's own writer, a person id and their name; null when nobody is named, and on every row that is
   * not a question (D-509: an instruction's person is its `expert`).
   */
  owner: { id: string; name: string } | null;
  /**
   * D-509: the row's expert, on a row that takes one: the person or department a person chose, "none", or until
   * someone chooses, who the app suggests by the row's subject area (D-302, `suggested`); null where nobody is on file.
   * The ask dialogs pre-pick it and a person confirms.
   */
  expert: QuestionExpert | null;
  /**
   * Parsing step 2: what the second, independent read called this row when the two reads differ
   * on whether it is a question. Listed as a question until a person settles it; null otherwise.
   */
  reads_differ: string | null;
  /** What people settled for the same words on other RFPs, as the row's sentences (lessonsFor). */
  taught: string[];
  /** Who gave the row its kind on another RFP, when it has that kind: the reason a carried row waits to be confirmed. */
  kind_from: string | null;
  /** D-069: what the library read found for a question, with its best answer. */
  library: { level: CoverageLevel; best: { id: string; title: string; trust_status: string; score: number } | null } | null;
  /** Parsing step 3: the file the row came from, and the passages its words were copied from, for the page beside the list. */
  file: string | null;
  passages: string[];
  /** D-427: a heading whose section was sent to an expert, which Join leaves alone. */
  sent_section: boolean;
  /**
   * Set when the row names passages and none of them is in the file's current read: Read again cut the
   * file differently and kept this row because someone worked on it, so its words show on no page.
   */
  passage_gone: boolean;
  /**
   * Parsing step 4: set when the words came from a scanned page. `confidence` is the mean over the picture-read
   * passages (null for a scan's own hidden text layer, which says nothing about itself); `doubtful` the words
   * the engine was under 70% sure of; `open` while no person has checked the words against the page.
   */
  scan: { source: "picture" | "layer"; confidence: number | null; doubtful: Array<{ word: string; conf: number }>; open: boolean } | null;
  /** D-393: set when a person changed the row's words, with who, when and the file's words before; null otherwise. */
  words: WordsChange | null;
  /** The row this one repeats, when a read listed one question twice for one answer cell (PECO); null otherwise. */
  twin_of: { requirement_id: string; label: string | null } | null;
  /** D-523: set when a person ticked the row as worked through, with who and when; null otherwise. */
  checked: { by: string; at: string } | null;
}

/** A library file as the artifacts list shows it (D-021). */
export interface ArtifactFileView {
  content_item_id: string;
  title: string;
  /** The entry's trust: an unreviewed import's title is its file's words, not TSI's yet. */
  trust_status: string;
  valid_through: string | null;
  state: "current" | "expiring" | "expired" | "replaced";
}

export interface ArtifactView {
  id: string;
  name: string;
  provided: boolean;
  /** "Nikki Parker, Sep 23" when a person marked it provided. */
  provided_note: string | null;
  /** The library file attached, if it came from the library. */
  attached: ArtifactFileView | null;
  /** The current library file that would satisfy it, when nothing current is attached. */
  suggestion: ArtifactFileView | null;
  /** "TSI Canada W-9" when the library holds that kind of file; null for forms. */
  wanted: string | null;
  /** D-024: resumes or bios, chosen per person rather than as one file. */
  personnel: PersonnelState | null;
  /** D-401: the expert's file put in the bid for it, as a copy on Exhibits: whose copy it is, and its name. */
  expert_copy: { expert: string | null; file_name: string; on_link: boolean } | null;
  /** D-150: what it is and when it is due, once sorted; null while not sorted yet. */
  kind: RequiredFormKind | null;
  timing: RequiredFormTiming | null;
  condition: string | null;
  citations: CitationRef[];
  /** D-412: where the form stands on the work list, and where it is in the RFP; null for a plain requirement. */
  work: FormWorkView | null;
}

/** Parsing step 2: how much of a file the latest requirements read accounted for; step 3, who confirmed its list. */
export interface FileReadView {
  package_item_id: string;
  name: string;
  read_at: string;
  /** A PDF, whose pages Requirements draws beside the list; any other file shows its passages. */
  pdf: boolean;
  /** The file's rows, headings left out, and the rows the two reads differ on. */
  rows: number;
  to_confirm: number;
  /** D-196: who confirmed the list on the latest read, and when; `earlier` when only an earlier read was confirmed. */
  confirmed: { by: string; at: string } | null;
  earlier: { by: string; at: string } | null;
  passages: number;
  accounted: number;
  /** The passages no read gave a kind, where they are and how they start. */
  unaccounted: Array<{ where: string; text: string }>;
  /** Passages not read beyond the ones listed. */
  more_unread: number;
  /** Passages the read called page furniture and listed no row for, where they are and how they start. D-349: a row a person added from one takes it off. */
  furniture: Array<{ passage_id: string; where: string; text: string }>;
  more_furniture: number;
  read_once: number;
  complete: boolean;
  /** Why the file had no passages to read, in words. */
  message: string | null;
  /** Parsing step 4: how the file's scanned pages were read; null for a file with none. */
  scan: FileScanView | null;
  /** D-311: words that still have a letter the reader could not read, each once, by page then place on it; null for a file with none. */
  lost_letters: { words: Array<{ page: number | null; word: string }>; more: number } | null;
}

export interface FileScanView {
  /** Pages read off their picture, pages whose hidden text layer was kept, and the file's page count. */
  pictures: number;
  layers: number;
  pages: number | null;
  /** Scanned pages not read yet, and whether a scanned-page job of this file is queued or running. */
  pending: number;
  reading: boolean;
  /** Mean over the picture-read pages, 0 to 100. */
  confidence: number | null;
  /** Picture-read pages whose words are doubtful (under 70). */
  doubtful_pages: number[];
  /** Pages tried and read as nothing, and why in words. */
  not_read: Array<{ page: number; why: string }>;
  /** Rows from the file's scanned pages whose words wait on a person's check. */
  words_open: number;
}

const NOT_READ_WHY: Record<string, string> = {
  blank: "nothing on it",
  unreadable: "too faint to read",
  timeout: "it took too long to read",
  memory: "it was too large to read",
  page_limit: "past the page limit",
  error: "the reader stopped",
};

export interface RequirementsData {
  rows: RequirementView[];
  /** The latest requirements read of each file, in name order; empty before the first read on passages. */
  reads: FileReadView[];
  artifacts: ArtifactView[];
  /** D-352: rows someone removed, to put back. */
  removed: RemovedRowView[];
  facts: { requirements: number; headings: number; questions: number; slots: number; gates: number; unresolved: number; places_to_confirm: number; places_suggested: number; places_said: number; instructions: number };
  /** D-069: the library read's counts, whether one is running, and when it last ran. */
  /** D-375: `unchecked` counts the questions on the list now that the read gave no level. */
  coverage: { counts: Record<CoverageLevel, number>; unchecked: number; at: string | null; running: boolean } | null;
}

const NATURAL = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

import { destinations, leavesWord, saidCount, toConfirm, waitingCount, type Destination } from "./destinations";
import { headingPrints, type HeadingPrintView } from "./heading-print";
import { printsQuestion, questionPrintSetters } from "./question-print";
export { restoreLabels } from "@/lib/rfp/source-label";
import { restoreByFile } from "@/lib/rfp/source-label";
import { peopleNames } from "@/lib/people/roster";
import { askedByGate, choiceSplit, verdictState, type Verdict } from "@/lib/review/gate-verdicts";
import { joinNames } from "@/lib/review/verdict-words";
import { passedByExperts } from "./gates";
import { listedGate } from "./gateable";
import { formCopies, type FormCopy } from "@/lib/review/expert-copy";
import { formWorkViews, type FormWorkView } from "@/lib/forms/form-work";

/**
 * Loads the source references behind `ids` (and their files) once, and returns a lookup that
 * turns a row's reference ids into citations: "Solicitation.pdf · page 7" with the excerpt.
 */
export function citer(db: Db, ids: string[]): (ids: string[]) => CitationRef[] {
  const refIds = [...new Set(ids)];
  const refs = refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const itemIds = [...new Set(refs.filter((r) => r.source_object_type === "package_item").map((r) => r.source_object_id))];
  const files = new Map(
    itemIds.length
      ? db.select({ id: package_items.package_item_id, name: package_items.original_filename }).from(package_items).where(inArray(package_items.package_item_id, itemIds)).all().map((f) => [f.id, f.name] as const)
      : [],
  );
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));
  return (ids) =>
    ids
      .map((id) => refById.get(id))
      .filter((r) => r !== undefined)
      .map((r) => ({
        id: r.source_reference_id,
        package_item_id: r.source_object_id,
        locator: r.locator_value,
        label: [files.get(r.source_object_id), r.locator_value ? readableLocator(r.locator_value) : null].filter(Boolean).join(" · "),
        excerpt: r.evidence_text,
      }));
}

/** D-235: the expert questions on each row that went out, oldest first. A draft, one waiting to be approved and a withdrawn one aren't the expert's yet. */
function expertsByRow(db: Db, rfp_id: string, roster: Parameters<typeof actorName>[1]): Map<string, GateExpert[]> {
  const out = new Map<string, GateExpert[]>();
  const rows = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, rfp_id), inArray(sme_questions.status, ["approved_for_dispatch", "awaiting_response", "answered"])))
    .all()
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const q of rows) {
    if (!q.requirement_id || !q.sme_person_id) continue;
    const list = out.get(q.requirement_id) ?? [];
    list.push({ person_id: q.sme_person_id, name: actorName(q.sme_person_id, roster), status: q.status === "answered" ? "answered" : "out", due_at: q.due_at, answered_at: q.answered_at, answer: q.status === "answered" ? q.answer_text : null, verdict: q.verdict ?? null, via: "row" });
    out.set(q.requirement_id, list);
  }
  return out;
}

/** A list read this slow logs each part's time, so a slow list on live says which part to fix. */
const SLOW_LIST_MS = 150;

export function requirementsView(db: Db, rfp_id: string): RequirementsData {
  const s = splits();
  // A question a person removed (src/lib/extract/edit.ts) leaves the list, and its gate with it.
  const reqs = s.part("order", () => inDocumentOrder(db, rfp_id));
  const live = new Set(reqs.map((r) => r.requirement_id));
  const gates = s.part("gates", () => db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().filter((g) => live.has(g.requirement_id)));
  // D-150: a row merged into another never shows.
  const artifacts = s.part("forms", () => db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().filter((a) => !a.merged_into));
  const libraryStates = s.part("form_files", () => new Map(artifactLibraryStates(db, rfp_id).map((l) => [l.required_artifact_id, l])));
  const personnel = s.part("personnel", () => personnelStates(db, rfp_id));

  const cite = s.part("citations", () => citer(db, [...reqs, ...gates, ...artifacts].flatMap((r) => r.source_reference_ids)));

  const roster = s.part("people", () => peopleNames(db));
  const expertOf = s.part("experts", () => questionExperts(db, rfp_id));
  const sentSections = new Set(
    db.select({ id: expert_documents.heading_requirement_id }).from(expert_documents).where(eq(expert_documents.rfp_id, rfp_id)).all().flatMap((d) => (d.id ? [d.id] : [])),
  );
  const gateByReq = new Map(gates.map((g) => [g.requirement_id, g] as const));
  // D-584: every department a gate's group names, archived ones too, so an archived group keeps its name.
  const groupDepts = s.part("gate_groups", () => {
    const ids = [...new Set(gates.map((g) => g.department_id).filter((id): id is string => !!id))];
    return new Map((ids.length ? db.select().from(departments).where(inArray(departments.department_id, ids)).all() : []).map((d) => [d.department_id, d] as const));
  });
  const read = s.part("coverage", () => latestCoverage(db, rfp_id));
  const libraryByReq = new Map((read?.rows ?? []).map((r) => [r.requirement_id, r] as const));
  const coverageJob = latestStepJob(db, rfp_id, "coverage");
  // D-174: a heading carries no number of its own, so an inserted one doesn't repeat the row above's.
  // A row a person adds below another shares its ordinal, so it reads "#69a" rather than a second "#69".
  const repeats = new Map<number, number>();
  const unlabeled = new Map(
    reqs
      .filter((r) => !r.source_label && !isHeading(r))
      .map((r) => {
        const n = repeats.get(r.ordinal) ?? 0;
        repeats.set(r.ordinal, n + 1);
        return [r.requirement_id, `#${r.ordinal + 1}${n ? String.fromCharCode(96 + Math.min(n, 26)) : ""}`] as const;
      }),
  );
  const fileOf = s.part("files", () => fileOfRows(db, rfp_id, reqs));
  const restored = restoreByFile(reqs.map((r) => ({ label: r.source_label ?? "", file: fileOf.get(r.requirement_id) ?? null })));
  const labelOf = (r: (typeof reqs)[number]) => (r.source_label ? (restored.get(r.source_label) ?? r.source_label) : isHeading(r) ? `H${levelOf(r)}` : (unlabeled.get(r.requirement_id) ?? `#${r.ordinal + 1}`));
  const labelById = new Map(reqs.map((r) => [r.requirement_id, labelOf(r)] as const));

  const proposals = s.part("proposals", () => openProposalsByGate(db, rfp_id));
  const made = s.part("made_by", () => madeByPerson(db, rfp_id));
  const lessons = s.part("lessons", () => lessonsHeld(db, rfp_id));
  const experts = s.part("row_experts", () => expertsByRow(db, rfp_id, roster));
  // D-271: on a gate, everyone asked about it, sections they confirm whole included, with what each said.
  const asked = s.part("asked", () => askedByGate(db, rfp_id));
  // D-271, D-448: a pass every expert asked cleared is stored under the last of them, but reads as theirs together,
  // by name. Only those who said "meets" are named (D-447: a name only with proof), even when someone asked since
  // has not said yet and the gate is not settled again.
  const decidedBy = (g: typeof requirement_gates.$inferSelect): Pick<GateView, "decided_by" | "deciders" | "by_experts"> => {
    if (!g.decided_by) return { decided_by: null, deciders: [], by_experts: false };
    const meets = (asked.get(g.gate_id) ?? []).filter((a) => a.verdict === "meets");
    const said = meets.length && g.final_disposition === "pass" && passedByExperts(db, g) ? meets : [];
    // Named as the Asked list under the gate names them, one entry per person or department.
    const byExperts = [...new Map(said.map((a) => [a.department_id ?? a.person_id, { name: a.department_id ? a.name : actorName(a.person_id, roster), department: !!a.department_id }])).values()];
    const deciders = byExperts.length ? byExperts : [{ name: actorName(g.decided_by, roster), department: false }];
    return { decided_by: joinNames(deciders.map((d) => d.name)), deciders, by_experts: byExperts.length > 0 };
  };
  const gateExperts = (g: typeof requirement_gates.$inferSelect) =>
    asked.get(g.gate_id)?.map((a): GateExpert => ({ person_id: a.person_id, name: a.department_id ? a.name : actorName(a.person_id, roster), department_id: a.department_id, status: a.answered_at || a.verdict ? "answered" : "out", due_at: a.due_at, answered_at: a.answered_at, answer: a.answered_at ? a.note : null, verdict: a.verdict, via: a.via })) ?? experts.get(g.requirement_id) ?? [];
  // D-402: a one-choice gate's choices, who named which, and the gate each choice row belongs to.
  const textById = new Map(reqs.map((r) => [r.requirement_id, r.requirement_text] as const));
  const liveRow = new Set(reqs.filter((r) => r.status !== REMOVED_STATUS).map((r) => r.requirement_id));
  const keptOf = new Map(gates.flatMap((g) => (g.choice_requirement_ids ?? []).filter((id) => id !== g.requirement_id).map((id) => [id, g.requirement_id] as const)));
  const choicesView = (g: typeof requirement_gates.$inferSelect) => {
    const list = asked.get(g.gate_id);
    const ids = (g.choice_requirement_ids ?? []).filter((id) => liveRow.has(id));
    const live = ids.length >= 2 ? ids : [];
    const named = live.length && verdictState(list, live) === "meets" ? (list!.find((a) => a.verdict === "meets")?.choice ?? null) : null;
    const kept = keptOf.get(g.requirement_id);
    return {
      // D-455: read with the gate's choices, as the settle reads it.
      redirected: verdictState(list, live) === "redirected",
      choices: live.length ? live.map((id) => ({ name: labelById.get(id) ?? "", text: textById.get(id) ?? "" })) : null,
      split: live.length ? choiceSplit(list).map((c) => ({ choice: textById.get(c.choice) ?? "", names: c.names })) : [],
      choice_of: g.final_disposition === "not_a_gate" && kept && g.decision_notes?.startsWith("A choice in the gate on") ? { id: kept, name: labelById.get(kept) ?? "" } : null,
      chosen: named ? (textById.get(named) ?? null) : null,
    };
  };
  const twinOf = s.part("twins", () => twinsOfRows(db, rfp_id, reqs, fileOf));
  const scanOf = s.part("scans", () => scansOfRows(db, reqs, textOpenRows(db, rfp_id)));
  const gone = s.part("gone", () => passagesGone(db, reqs));
  // D-393: a row typed by hand has no file words, so a change to it is not marked.
  const changedWords = s.part("words_changed", () => wordsChanged(db, rfp_id, new Map(reqs.filter((r) => fileOf.get(r.requirement_id)).map((r) => [r.requirement_id, r.requirement_text] as const)), roster));
  const ticked = s.part("checked", () => checkedRows(db, rfp_id));
  const goes = s.part("places", () => destinations(db, rfp_id, roster));
  const prints = s.part("prints", () => headingPrints(db, rfp_id, { roster }));
  const wordsSetBy = s.part("question_words", () => reqs.some((r) => r.question_print === false) ? questionPrintSetters(db, rfp_id, roster) : new Map<string, { by: string; at: string }>());
  // D-578: every gate carries its heading path, so the paths are read whenever the RFP has a gate.
  const pathsOf = reqs.some((r) => r.question_print === false) || gateByReq.size ? headingPaths(reqs) : new Map<string, typeof reqs>();
  const questionWordsOf = (r: (typeof reqs)[number]): QuestionWordsView | null => {
    if (r.kind !== "question") return null;
    // A person sent the answer outside the Word response, so the setting has nothing to change there.
    if (printsQuestion(r)) return leavesWord(goes.get(r.requirement_id) ?? undefined) ? null : { print: true, by: null, at: null, heading: null };
    const w = wordsSetBy.get(r.requirement_id);
    return { print: false, by: w?.by ?? null, at: w?.at ?? null, heading: pathsOf.get(r.requirement_id)?.at(-1)?.requirement_text ?? null };
  };

  const rows: RequirementView[] = s.part("build", () =>
    reqs.map((r) => {
    const g = gateByReq.get(r.requirement_id);
    return {
      id: r.requirement_id,
      label: labelOf(r),
      source_label: r.source_label,
      text: r.requirement_text,
      kind: r.kind,
      heading_level: isHeading(r) ? levelOf(r) : null,
      mandatory: r.mandatory_level,
      response: r.response_type,
      category: r.category,
      character_limit: r.character_limit,
      page_limit: r.page_limit,
      evaluation_weight: r.evaluation_weight,
      answer_slot: r.answer_slot ? { sheet: r.answer_slot.sheet, cell: r.answer_slot.cell } : null,
      slot: r.answer_slot ? `${r.answer_slot.sheet} ${r.answer_slot.cell}` : null,
      goes: goes.get(r.requirement_id) ?? null,
      prints: prints.get(r.requirement_id) ?? null,
      question_words: questionWordsOf(r),
      parent_label: r.parent_requirement_id ? (labelById.get(r.parent_requirement_id) ?? null) : null,
      citations: cite(r.source_reference_ids),
      reads_differ: r.second_read_kind ?? null,
      kind_from: carriedKind(lessons, { text: r.requirement_text, kind: r.kind }, (id) => actorName(id, roster), shortDay),
      taught: taughtLines(lessons, { text: r.requirement_text, kind: r.kind, reads_differ: r.second_read_kind ?? null, gate: g ? { system: !!g.ai_run_id } : null }, (id) => actorName(id, roster), shortDay),
      // D-509: a question's own writer; an instruction's person is its expert.
      owner: r.proposed_domain_owner_id && r.kind === "question" ? { id: r.proposed_domain_owner_id, name: actorName(r.proposed_domain_owner_id, roster) } : null,
      expert: OWNABLE_KINDS.includes(r.kind) ? expertOf(r) : null,
      file: fileOf.get(r.requirement_id) ?? null,
      passages: r.passage_ids ?? [],
      sent_section: sentSections.has(r.requirement_id),
      passage_gone: gone.has(r.requirement_id),
      scan: scanOf.get(r.requirement_id) ?? null,
      words: changedWords.get(r.requirement_id) ?? null,
      twin_of: twinOf.get(r.requirement_id) ?? null,
      checked: (() => {
        const t = ticked.get(r.requirement_id);
        return t ? { by: actorName(t.by, roster), at: t.at } : null;
      })(),
      library: (() => {
        const c = libraryByReq.get(r.requirement_id);
        return c ? { level: c.level, best: c.best ? { id: c.best.content_item_id, title: c.best.title, trust_status: c.best.trust_status, score: c.best.score } : null } : null;
      })(),
      gate: g
        ? {
            gate_id: g.gate_id,
            category: g.gate_category,
            classification: g.system_classification,
            rationale: g.system_rationale,
            confidence: g.confidence,
            disposition: g.final_disposition,
            ...decidedBy(g),
            decided_at: g.decided_at,
            notes: g.decision_notes,
            citations: cite(g.source_reference_ids),
            proposable: proposable(g, r.category),
            proposed: (() => {
              const p = proposals.get(g.gate_id);
              return p ? { statement: p.statement, by: actorName(p.by, roster), at: p.at } : null;
            })(),
            made_by: (() => {
              const m = made.get(g.gate_id);
              return m ? { name: actorName(m.by, roster), at: m.at, via: m.via } : null;
            })(),
            removable: made.has(g.gate_id) && !g.ai_run_id && g.final_disposition === "unresolved" && !g.decided_by && !proposals.has(g.gate_id),
            experts: gateExperts(g),
            ...choicesView(g),
            under: headingPathLine(pathsOf.get(r.requirement_id) ?? [], r.requirement_id),
            signet_reason: g.ai_run_id || !made.has(g.gate_id) ? g.gate_category.replace(/[_/]+/g, " ").replace(/\s+/g, " ").trim() || null : null,
            group: (() => {
              const d = g.department_id ? groupDepts.get(g.department_id) : undefined;
              return d ? { department_id: d.department_id, key: d.key, name: d.name, archived: !!d.archived_at, by: g.department_set_by ? actorName(g.department_set_by, roster) : null, at: g.department_set_at } : null;
            })(),
          }
        : null,
    };
  }),
  );

  // Design plan: labels in natural order, so 1.2 comes before 1.10. Extraction order breaks ties.
  // D-174: once the RFP has headings, the list reads in the RFP's own order so each row sits under its heading.
  if (!reqs.some(isHeading)) rows.sort((a, b) => NATURAL.compare(a.label, b.label));

  const copies = s.part("form_copies", () => formCopies(db, rfp_id));
  const works = s.part("form_work", () => formWorkViews(db, rfp_id));
  const copyLine = (c: FormCopy | undefined) => (c ? { expert: c.expert, file_name: c.file_name, on_link: c.on_link } : null);
  const reads = s.part("file_reads", () => fileReads(db, rfp_id, roster, reqs));
  const removed = s.part("removed", () => removedRows(db, rfp_id, roster));
  s.log("requirements", "list parts", { rfp_id, rows: rows.length }, SLOW_LIST_MS);
  return {
    rows,
    reads,
    removed,
    artifacts: artifacts.map((a) => {
      const lib = libraryStates.get(a.required_artifact_id);
      return {
        id: a.required_artifact_id,
        name: a.name,
        provided: a.provided,
        provided_note: a.provided && a.provided_by ? `${actorName(a.provided_by, roster)}${a.provided_at ? `, ${shortDay(a.provided_at)}` : ""}` : null,
        attached: lib?.attached ? fileView(lib.attached) : null,
        suggestion: lib?.suggestion ? fileView(lib.suggestion) : null,
        wanted: lib?.wanted ?? null,
        personnel: personnel.get(a.required_artifact_id) ?? null,
        expert_copy: copyLine(copies.get(a.required_artifact_id)),
        kind: a.kind,
        timing: a.timing,
        condition: a.condition,
        citations: cite(a.source_reference_ids),
        work: works.get(a.required_artifact_id) ?? null,
      };
    }),
    facts: {
      // D-375: the tab's count, so the All view and the count line say the same number. Headings are rows, not requirements.
      requirements: reqs.filter((r) => !isHeading(r)).length,
      headings: reqs.filter(isHeading).length,
      questions: reqs.filter((r) => r.kind === "question").length,
      slots: reqs.filter((r) => r.answer_slot).length,
      // D-375: the gates the Gates view lists; a suggestion a person settled as not a gate left that list.
      gates: gates.filter((g) => listedGate(g.final_disposition)).length,
      unresolved: gates.filter((g) => g.final_disposition === "unresolved").length,
      places_to_confirm: toConfirm(goes),
      places_suggested: waitingCount(goes),
      places_said: saidCount(goes),
      instructions: reqs.filter((r) => r.kind === "instruction").length,
    },
    coverage:
      read || isJobLive(coverageJob)
        ? { counts: read?.counts ?? { approved: 0, unreviewed_only: 0, partial: 0, none: 0 }, unchecked: read?.unchecked ?? 0, at: read?.at ?? null, running: isJobLive(coverageJob) }
        : null,
  };
}

/** The rows whose passages are all gone from their file's current read (a kept row after Read again cut it differently). */
export function passagesGone(db: Db, reqs: ReadonlyArray<{ requirement_id: string; passage_ids?: string[] | null }>): Set<string> {
  const ids = [...new Set(reqs.flatMap((r) => r.passage_ids ?? []))];
  const found = new Set<string>();
  for (let k = 0; k < ids.length; k += 500)
    for (const p of db.select({ id: document_passages.passage_id }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(k, k + 500))).all()) found.add(p.id);
  return new Set(reqs.filter((r) => (r.passage_ids ?? []).length > 0 && !(r.passage_ids ?? []).some((id) => found.has(id))).map((r) => r.requirement_id));
}

/** Each row read from a scanned page: how, how clearly, the doubtful words, and whether its words still wait on a person. */
function scansOfRows(db: Db, reqs: Array<{ requirement_id: string; passage_ids?: string[] | null }>, open: ReadonlyMap<string, string | null>): Map<string, NonNullable<RequirementView["scan"]>> {
  const ids = [...new Set(reqs.flatMap((r) => r.passage_ids ?? []))];
  const style = new Map<string, NonNullable<(typeof document_passages.$inferSelect)["style"]["ocr"]>>();
  for (let k = 0; k < ids.length; k += 500) {
    for (const p of db.select({ id: document_passages.passage_id, style: document_passages.style }).from(document_passages).where(inArray(document_passages.passage_id, ids.slice(k, k + 500))).all()) if (p.style.ocr) style.set(p.id, p.style.ocr);
  }
  const out = new Map<string, NonNullable<RequirementView["scan"]>>();
  if (!style.size) return out;
  for (const r of reqs) {
    const found = (r.passage_ids ?? []).flatMap((id) => (style.has(id) ? [style.get(id)!] : []));
    if (!found.length) continue;
    const sure = found.filter((o) => o.confidence != null);
    out.set(r.requirement_id, {
      source: found.some((o) => o.source === "picture") ? "picture" : "layer",
      confidence: sure.length ? Math.round(sure.reduce((n, o) => n + o.confidence!, 0) / sure.length) : null,
      doubtful: found.flatMap((o) => o.doubtful),
      open: open.has(r.requirement_id),
    });
  }
  return out;
}

/** How many passages a "not read" list names before it says how many more. D-376: the Left off the list view lists them (was 20, a fold). */
const UNREAD_SHOWN = 200;
/** D-311: words with a lost letter listed under a file; the rest are counted. */
const LOST_SHOWN = 10;

/** D-311: each file's words that still have a lost letter, each once, by page and then by place on the page. */
export function lostLettersOf(db: Db, ids: string[]): Map<string, FileReadView["lost_letters"]> {
  const out = new Map<string, FileReadView["lost_letters"]>();
  if (!ids.length) return out;
  const rows = db
    .select({ file: document_passages.package_item_id, page: document_passages.page, text: document_passages.text })
    .from(document_passages)
    .where(and(inArray(document_passages.package_item_id, ids), sql`instr(${document_passages.text}, char(65533)) > 0`))
    .orderBy(asc(document_passages.package_item_id), asc(document_passages.ordinal))
    .all();
  const byFile = new Map<string, Map<string, { page: number | null; word: string; at: number }>>();
  rows.forEach((p, at) => {
    const seen = byFile.get(p.file) ?? new Map<string, { page: number | null; word: string; at: number }>();
    for (const word of lostWords(p.text)) if (!seen.has(word)) seen.set(word, { page: p.page, word, at });
    byFile.set(p.file, seen);
  });
  for (const [file, seen] of byFile) {
    if (!seen.size) continue;
    const words = [...seen.values()].sort((a, b) => (a.page ?? Infinity) - (b.page ?? Infinity) || a.at - b.at).map(({ page, word }) => ({ page, word }));
    out.set(file, { words: words.slice(0, LOST_SHOWN), more: Math.max(0, words.length - LOST_SHOWN) });
  }
  return out;
}

/** The latest requirements read of each file still in the package, with who confirmed its list, in name order. */
/** `rows`: the RFP's live rows when the caller has them, so their passages are not read again. */
export function fileReads(db: Db, rfp_id: string, roster = peopleNames(db), rows?: ReadonlyArray<{ passage_ids: string[] | null }>): FileReadView[] {
  const states = listStates(db, rfp_id);
  if (!states.length) return [];
  const reads = new Map(db.select().from(requirement_reads).where(inArray(requirement_reads.requirement_read_id, states.map((s) => s.requirement_read_id))).all().map((r) => [r.package_item_id, r] as const));
  const pdfs = new Set(
    db
      .select({ id: package_items.package_item_id, mime: package_items.mime_type, name: package_items.original_filename })
      .from(package_items)
      .where(inArray(package_items.package_item_id, states.map((s) => s.package_item_id)))
      .all()
      .filter((f) => f.mime === "application/pdf" || !!f.name?.toLowerCase().endsWith(".pdf"))
      .map((f) => f.id),
  );
  // D-349: a passage a row holds is on the list, so it leaves "not listed".
  const held = new Set(
    (rows ?? db.select({ passage_ids: requirements.passage_ids, status: requirements.status }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().filter((r) => r.status !== REMOVED_STATUS)).flatMap((r) => r.passage_ids ?? []),
  );
  const notListed = (ids: string[]) => ids.filter((id) => !held.has(id));
  const unreadIds = [...reads.values()].flatMap((r) => [...r.unaccounted_ids.slice(0, UNREAD_SHOWN), ...notListed(r.furniture_ids).slice(0, UNREAD_SHOWN)]);
  const passages = new Map(unreadIds.length ? db.select().from(document_passages).where(inArray(document_passages.passage_id, unreadIds)).all().map((p) => [p.passage_id, p] as const) : []);
  const said = (c: { by: string; at: string } | null) => (c ? { by: actorName(c.by, roster), at: c.at } : null);
  const covers = new Map(passageCoverage(db, rfp_id).map((c) => [c.package_item_id, c] as const));
  const lost = lostLettersOf(db, states.map((s) => s.package_item_id));
  const scanned = states.filter((s) => (covers.get(s.package_item_id)?.scans.picture.length ?? 0) > 0).map((s) => s.package_item_id);
  // Picture-read pages whose words the engine doubts: a page is doubtful when its least sure passage is under the line.
  const doubtfulPages = new Map<string, number[]>();
  for (let k = 0; k < scanned.length; k += 50) {
    const worst = new Map<string, number>();
    for (const p of db.select({ file: document_passages.package_item_id, page: document_passages.page, style: document_passages.style }).from(document_passages).where(inArray(document_passages.package_item_id, scanned.slice(k, k + 50))).all()) {
      if (p.page == null || p.style.ocr?.source !== "picture" || p.style.ocr.confidence == null) continue;
      const key = `${p.file}\u0000${p.page}`;
      worst.set(key, Math.min(worst.get(key) ?? 100, p.style.ocr.confidence));
    }
    for (const [key, conf] of worst) {
      if (conf >= DOUBTFUL_UNDER) continue;
      const [file, page] = key.split("\u0000");
      doubtfulPages.set(file, [...(doubtfulPages.get(file) ?? []), Number(page)].sort((a, b) => a - b));
    }
  }
  return states.map((s) => {
    const r = reads.get(s.package_item_id)!;
    const listed = (ids: string[]) =>
      ids.slice(0, UNREAD_SHOWN).flatMap((id) => {
        const p = passages.get(id);
        return p ? [{ passage_id: id, where: p.page ? `page ${p.page}` : readableLocator(p.locator), text: p.text.length > 140 ? `${p.text.slice(0, 139)}…` : p.text }] : [];
      });
    const shown = listed(r.unaccounted_ids).map(({ where, text }) => ({ where, text }));
    const offList = notListed(r.furniture_ids);
    const furniture = listed(offList);
    return {
      package_item_id: s.package_item_id,
      name: s.name,
      read_at: s.read_at,
      pdf: pdfs.has(s.package_item_id),
      rows: s.rows,
      to_confirm: s.to_confirm,
      confirmed: said(s.confirmed),
      earlier: said(s.earlier),
      passages: r.passage_count,
      accounted: r.accounted,
      unaccounted: shown,
      more_unread: r.unaccounted_ids.length - shown.length,
      furniture,
      more_furniture: offList.length - furniture.length,
      read_once: s.read_once,
      complete: s.complete,
      message: r.message,
      lost_letters: lost.get(s.package_item_id) ?? null,
      scan: (() => {
        const sc = covers.get(s.package_item_id)?.scans;
        if (!sc || !(sc.picture.length || sc.layer.length || sc.pending.length || sc.not_read.length)) return null;
        return {
          pictures: sc.picture.length,
          layers: sc.layer.length,
          pages: covers.get(s.package_item_id)?.page_count ?? null,
          pending: sc.pending.length,
          reading: !!scanReadWaiting(db, rfp_id, s.package_item_id),
          confidence: sc.confidence,
          doubtful_pages: doubtfulPages.get(s.package_item_id) ?? [],
          not_read: sc.not_read.map((n) => ({ page: n.page, why: NOT_READ_WHY[n.why] ?? "it could not be read" })),
          words_open: s.text_open,
        };
      })(),
    };
  });
}

const fileView = (d: AttachedDoc): ArtifactFileView => ({ content_item_id: d.content_item_id, title: d.title, trust_status: d.trust_status, valid_through: d.valid_through, state: d.state });

const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
