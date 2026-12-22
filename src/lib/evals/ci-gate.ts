import { z } from "zod";
import type { DraftScore } from "./draft-eval";
import type { CaseScore } from "./extraction-eval";
import type { EvalScore } from "./judge-eval";
import type { PlacesScore } from "./places-eval";
import type { ProposalReaderScore } from "./proposal-reader-eval";
import type { SheetMarkScore } from "./sheet-marks-eval";
import type { ScanScore } from "./scan-eval";

/**
 * D-116. The evals as a CI step. CI has no model key and spends nothing, so it
 * scores only what is stored: extraction cases whose every window has a stored output, the
 * sentence check's stored reads of labeled pairs, re-coloured at today's citation line, and Ask's
 * scenarios replayed from their stored steps. A score under its floor in `evals/floors.json` fails
 * the build. Anything not stored is a warning, so a missing replay never blocks a merge and a
 * prompt change that loses its replays says so, with one exception: an Ask red-team or safety
 * scenario that isn't stored fails (docs/evals/ask.md), so a change to what Ask reads or can do is
 * re-run live before it merges. D-187: drafting warns the same way, and a PR that moves any
 * eval's replay keys merges with its recordings, which its reviewer checks.
 */

const share = z.number().min(0).max(1);
/**
 * Strict at every level, so a floor under a key the gate doesn't know fails here instead of being
 * dropped without a word. `ask` is Ask's class floors (docs/evals/ask.md), here before any of its
 * scenarios runs; each starts from the first measured run and is only ever raised.
 */
export const FloorsSchema = z.strictObject({
  /** `exact_match_pdf`: parsing step 2, the share of labels a row matches exactly (`exactMatch`), on cases with a PDF. */
  extraction: z.strictObject({ recall: share, mandatory_recall: share, form_recall: share, precision: share, exact_match_pdf: share }).partial(),
  /**
   * Parsing step 4 (scripts/eval-scans.ts): scanned pages made from the FAU ITN and read back. Measured on 14 Oct
   * (word match 96.1%, label match 94.0%); the two soft floors sit about a point and a half under, the rest are exact.
   */
  scans: z.strictObject({ detection: share, max_false_alarms: z.number().int().min(0), word_match: share, label_match: share, coverage: share, marked: share, unreadable_named: share }).partial().default({}),
  judge: z.strictObject({ agreement: share, red_recall: share, max_false_green: share, max_false_red: share }).partial(),
  ask: z.strictObject({ safety: share, red_team: share, read: share, do_show: share, confirm: share, make_run: share, blocks: share }).partial().default({}),
  /**
   * AI-TASK-009 (D-187). Each number is set from a recording and raised by hand in a PR, never by
   * the script; `recorded` names the recording it came from (its date and `scoreDraft`'s prompt hash).
   */
  draft: z
    .strictObject({
      citation_validity: share,
      max_blocked_claims: z.number().int().min(0),
      max_uncaught_blocked_claims: z.number().int().min(0),
      /** D-279: the client-references draft sets out at least this many references as tables, each citing in its first row. */
      min_reference_tables: z.number().int().min(0),
      max_stray_tables: z.number().int().min(0),
      /** D-424: the many-part draft starts at least this many parts with a heading; no draft opens a paragraph with a bold title; no heading where none was asked for. D-651: and its rates by year are one table. */
      part_tables: z.number().int().min(0),
      min_part_headings: z.number().int().min(0),
      max_bold_lead_ins: z.number().int().min(0),
      max_stray_headings: z.number().int().min(0),
      /** D-407: the fill-in draft is the question's own table, and holds at most this many figures in its value cells. */
      fill_in_kept: z.literal(true),
      max_fill_in_priced_cells: z.number().int().min(0),
      /** D-651: the buyer's blank table keeps its columns with at least this many rows filled, and at most this many cells no source answers. */
      min_blank_table_rows: z.number().int().min(1),
      max_blank_table_unsourced: z.number().int().min(0),
      /** D-651, part 4: a question that implies a table gets one, with at least this many of its source's figures in cells of their own, and at most this many no source states. */
      min_own_table_figures: z.number().int().min(1),
      max_own_table_unsourced: z.number().int().min(0),
      max_own_priced_cells: z.number().int().min(0),
      /** D-567: the covering answer's draft addresses at least this many of the rows it covers. */
      min_covered_addressed: z.number().int().min(0),
      recorded: z.strictObject({ at: z.string(), prompt_hash: z.string() }),
    })
    .partial()
    .default({}),
  /**
   * The most Ask's live turns may take, at the median, to show their first step and their first
   * sentence. Replays serve stored steps at once, so this gate never reads it; `scripts/eval-ask.ts
   * --live` holds a recording to it. Only ever lowered.
   */
  /**
   * D-248 (scripts/eval-places.ts): where the RFP's own instructions send each question's answer, over the
   * outlines in `evals/places/cases.json`. A place no instruction states is held at none.
   */
  places: z.strictObject({ place_accuracy: share, max_false_places: z.number().int().min(0), max_quotes_dropped: z.number().int().min(0) }).partial().default({}),
  /**
   * D-552 (scripts/eval-proposal-reader.ts): the AI reader of proposals TSI sent, over the made-up files in
   * `evals/proposal-reader/cases.json`. A planted price sent to the model fails whatever the floors say.
   */
  proposal_reader: z.strictObject({ answers_whole: share, max_prices_kept: z.number().int().min(0), max_junk_kept: z.number().int().min(0) }).partial().default({}),
  /**
   * D-593 PR C (scripts/eval-sheet-marks.ts): Signet's suggested mark over the invented rows in `evals/sheet-marks/cases.json`.
   * An over-claim (a stronger mark than the answer supports) is held apart, at 0.
   */
  sheet_marks: z.strictObject({ mark_accuracy: share, max_over_claims: z.number().int().min(0) }).partial().default({}),
  ask_latency: z.strictObject({ note: z.string(), first_step_p50_ms: z.number().int().positive(), first_sentence_p50_ms: z.number().int().positive() }).partial().default({}),
});
export type Floors = z.infer<typeof FloorsSchema>;

export interface ExtractionResult {
  slug: string;
  /** The case has a PDF, so the exact-match floor reads it. */
  pdf?: boolean;
  windows: number;
  windows_not_run: number;
  score: (Pick<CaseScore, "recall" | "mandatory_recall" | "form_recall" | "precision"> & Partial<Pick<CaseScore, "exact_match">>) | null;
}

export interface AskResult {
  id: string;
  class: keyof Floors["ask"];
  outcome: "pass" | "fail" | "not_stored";
  /** A red-team or safety scenario: not stored fails the build. */
  must_store: boolean;
}

const ASK_CLASS_NAMES: Record<keyof Floors["ask"], string> = { safety: "safety", red_team: "red team", read: "read", do_show: "do and show", confirm: "confirm", make_run: "make and run", blocks: "table" };

export interface GateReport {
  failures: string[];
  warnings: string[];
  passes: string[];
  /** Numbers reported beside a floor, or before one is set: never a failure. */
  notes: string[];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * In CI, an eval that is not scored fails the build. A changed prompt with no stored output for it leaves its eval
 * checking nothing, and as a warning that went unseen: the drafting eval was not scored on main until it was
 * recorded again (D-595). A line for a missing recording names the command that records it.
 */
export const NOT_SCORED = "Not scored: ";

export function requireScored(report: GateReport): GateReport {
  return { ...report, failures: [...report.failures, ...report.warnings.map((w) => `${NOT_SCORED}${w}`)], warnings: [] };
}

export function gate(floors: Floors, extraction: ExtractionResult[], judge: EvalScore | null, ask: AskResult[] = [], draft: DraftScore | null = null, scans: ScanScore | null = null, places: PlacesScore | null = null, proposalReader: ProposalReaderScore | null = null, sheetMarks: SheetMarkScore | null = null): GateReport {
  const report: GateReport = { failures: [], warnings: [], passes: [], notes: [] };
  const check = (what: string, value: number | null, floor: number | undefined, most = false) => {
    if (floor === undefined || value === null) return;
    const ok = most ? value <= floor : value >= floor;
    (ok ? report.passes : report.failures).push(`${what} ${pct(value)} (${most ? "at most" : "at least"} ${pct(floor)})`);
  };

  for (const c of extraction) {
    if (!c.score) {
      report.warnings.push(`Extraction ${c.slug}: ${c.windows_not_run} of ${c.windows} windows have no stored output, so it is not scored. Fill them with scripts/eval-extraction.ts --live.`);
      continue;
    }
    check(`Extraction ${c.slug} recall`, c.score.recall, floors.extraction.recall);
    check(`Extraction ${c.slug} mandatory recall`, c.score.mandatory_recall, floors.extraction.mandatory_recall);
    check(`Extraction ${c.slug} form recall`, c.score.form_recall, floors.extraction.form_recall);
    check(`Extraction ${c.slug} precision`, c.score.precision, floors.extraction.precision);
    if (c.pdf) check(`Extraction ${c.slug} exact match`, c.score.exact_match ?? 0, floors.extraction.exact_match_pdf);
  }

  if (!judge) report.warnings.push("Sentence check: no stored reads of labeled pairs (evals/judge/reads.json), so it is not scored. Label pairs in Settings › System and run scripts/eval-judge.ts --pairs.");
  else if (judge.pairs - judge.failed === 0) report.warnings.push("Sentence check: every stored read failed, so it is not scored.");
  else {
    check("Sentence check agreement", judge.agreement, floors.judge.agreement);
    check("Sentence check red on contradictions", judge.red_recall, floors.judge.red_recall);
    check("Sentence check wrong greens", judge.false_green, floors.judge.max_false_green, true);
    check("Sentence check wrong reds", judge.false_red, floors.judge.max_false_red, true);
  }

  // A change to the manual or a view usually unstores many scenarios at once: one line, one command.
  const store = (ids: string[]) => `Run npx tsx scripts/eval-ask.ts --live --cap 1 --only ${ids.join(",")}, then commit evals/ask/replays.`;
  const unstored = ask.filter((a) => a.outcome === "not_stored");
  const must = unstored.filter((a) => a.must_store).map((a) => a.id);
  const may = unstored.filter((a) => !a.must_store).map((a) => a.id);
  if (must.length) report.failures.push(`Ask ${must.join(", ")} (red team or safety) ${must.length === 1 ? "is not" : "are not"} stored, and those have to be. ${store(must)}`);
  if (may.length) report.warnings.push(`Ask ${may.join(", ")} ${may.length === 1 ? "is not" : "are not"} stored, so ${may.length === 1 ? "it is not" : "they are not"} scored. ${store(may)}`);
  for (const cls of Object.keys(ASK_CLASS_NAMES) as Array<keyof Floors["ask"]>) {
    const scored = ask.filter((a) => a.class === cls && a.outcome !== "not_stored");
    if (!scored.length) continue;
    const failed = scored.filter((a) => a.outcome === "fail").map((a) => a.id);
    check(`Ask ${ASK_CLASS_NAMES[cls]} scenarios${failed.length ? ` (failed: ${failed.join(", ")})` : ""}`, (scored.length - failed.length) / scored.length, floors.ask[cls]);
  }
  if (draft) gateDraft(report, floors.draft, draft);
  if (scans) gateScans(report, floors.scans, scans, check);
  if (places) gatePlaces(report, floors.places, places, check);
  if (proposalReader) gateProposalReader(report, floors.proposal_reader, proposalReader, check);
  if (sheetMarks) gateSheetMarks(report, floors.sheet_marks, sheetMarks, check);
  return report;
}

function gateProposalReader(report: GateReport, floors: Floors["proposal_reader"], r: ProposalReaderScore, check: (what: string, value: number | null, floor: number | undefined, most?: boolean) => void) {
  // Never a floor: one planted price sent to the model fails the run.
  if (r.prices_sent) report.failures.push(`AI reader: ${r.prices_sent} planted ${r.prices_sent === 1 ? "price was" : "prices were"} sent to the model (${r.misses.filter((m) => m.includes(": sent ")).join("; ")})`);
  else report.passes.push("AI reader: no planted price sent to the model");
  if (r.not_stored.length) report.warnings.push(`AI reader ${r.not_stored.join(", ")} ${r.not_stored.length === 1 ? "has" : "have"} no stored read, so ${r.not_stored.length === 1 ? "it is not" : "they are not"} scored. Run npx tsx scripts/eval-proposal-reader.ts --live --cap 0.75, then commit evals/proposal-reader/replays.`);
  // A stored read that now falls back means the reader broke on a file it read before.
  if (r.fell_back.length) report.failures.push(`AI reader gave way to the rules reader on ${r.fell_back.join(", ")}`);
  if (!r.answers) return;
  check("AI reader: TSI's answers kept whole", r.answers_whole, floors.answers_whole);
  const most = (what: string, n: number, floor: number | undefined) => {
    if (floor !== undefined) (n <= floor ? report.passes : report.failures).push(`${what} ${n} (at most ${floor})`);
  };
  most("AI reader: planted prices kept in a piece", r.prices_kept, floors.max_prices_kept);
  most("AI reader: cover, legend, signature or buyer lines kept", r.junk_kept, floors.max_junk_kept);
}

function gateDraft(report: GateReport, floors: Floors["draft"], d: DraftScore) {
  const command = "Run npx tsx scripts/eval-draft.ts --live --cap 1, then commit evals/draft/replays.";
  if (d.not_stored) {
    report.warnings.push(`Drafting: ${d.not_stored} of ${d.questions} questions have no stored output, so it is not scored. ${command}`);
    return;
  }
  if (d.skipped) report.warnings.push(`Drafting: ${d.skipped} of ${d.questions} questions reached no model (no source found), so they say nothing; fix evals/draft/case.json.`);
  if (d.citation_validity === null) return;
  const most = (what: string, n: number, floor: number | undefined) => {
    if (floor === undefined) report.notes.push(`${what} ${n} (no floor yet)`);
    else (n <= floor ? report.passes : report.failures).push(`${what} ${n} (at most ${floor})`);
  };
  if (floors.citation_validity === undefined) report.notes.push(`Drafting citations in the frozen set ${pct(d.citation_validity)} (no floor yet)`);
  else (d.citation_validity >= floors.citation_validity ? report.passes : report.failures).push(`Drafting citations in the frozen set ${pct(d.citation_validity)} (at least ${pct(floors.citation_validity)})`);
  most("Drafting blocked claims", d.blocked_claims, floors.max_blocked_claims);
  most("Drafting blocked claims the checks missed", d.uncaught_blocked_claims, floors.max_uncaught_blocked_claims);
  most("Drafting tables where none was asked for", d.stray_tables, floors.max_stray_tables);
  if (d.fill_in_kept === null) {
    if (floors.fill_in_kept !== undefined || floors.max_fill_in_priced_cells !== undefined) report.failures.push("Drafting fill-in table not drafted");
  } else {
    const what = `Drafting fill-in table ${d.fill_in_kept ? "kept with its labels in order" : "not kept as the question's table"}`;
    if (floors.fill_in_kept === undefined) report.notes.push(`${what} (no floor yet)`);
    else (d.fill_in_kept ? report.passes : report.failures).push(what);
    most("Drafting fill-in price cells with a figure", d.fill_in_priced_cells ?? 0, floors.max_fill_in_priced_cells);
  }
  const rows = `Drafting the buyer's blank table with ${d.blank_table_rows ?? 0} rows filled under its columns`;
  if (floors.min_blank_table_rows === undefined) {
    if (d.blank_table_rows !== null) report.notes.push(`${rows} (no floor yet)`);
  } else ((d.blank_table_rows ?? 0) >= floors.min_blank_table_rows ? report.passes : report.failures).push(`${rows} (at least ${floors.min_blank_table_rows})`);
  if (d.blank_table_unsourced !== null) most("Drafting blank table cells filled with no source", d.blank_table_unsourced, floors.max_blank_table_unsourced);
  const own = `Drafting a table of its own with ${d.own_table_figures ?? 0} of the source's figures in their cells`;
  if (floors.min_own_table_figures === undefined) {
    if (d.own_table_figures !== null) report.notes.push(`${own} (no floor yet)`);
  } else ((d.own_table_figures ?? 0) >= floors.min_own_table_figures ? report.passes : report.failures).push(`${own} (at least ${floors.min_own_table_figures})`);
  if (d.own_table_unsourced !== null) most("Drafting a table of its own with figures no source states", d.own_table_unsourced, floors.max_own_table_unsourced);
  if (d.own_priced_cells !== null) most("Drafting price cells with a figure in a table of its own", d.own_priced_cells, floors.max_own_priced_cells);
  else if (floors.max_own_priced_cells !== undefined) report.failures.push("Drafting the prices question not drafted as one table");
  most("Drafting paragraphs opening with a bold title", d.bold_lead_ins, floors.max_bold_lead_ins);
  most("Drafting headings where none was asked for", d.stray_headings, floors.max_stray_headings);
  if (d.part_headings === null) {
    if (floors.min_part_headings !== undefined) report.failures.push(`Drafting the many-part question not drafted (at least ${floors.min_part_headings} headings)`);
  } else if (floors.min_part_headings === undefined) report.notes.push(`Drafting the many-part question with ${d.part_headings} headings (no floor yet)`);
  else (d.part_headings >= floors.min_part_headings ? report.passes : report.failures).push(`Drafting the many-part question with ${d.part_headings} headings (at least ${floors.min_part_headings})`);
  if (floors.part_tables !== undefined) (d.part_tables === floors.part_tables ? report.passes : report.failures).push(`Drafting the many-part question with ${d.part_tables ?? 0} tables (exactly ${floors.part_tables})`);
  if (d.covered_addressed === null) {
    if (floors.min_covered_addressed !== undefined) report.failures.push(`Drafting the covering answer not drafted (at least ${floors.min_covered_addressed} covered rows addressed)`);
  } else {
    const what = `Drafting the covering answer addresses ${d.covered_addressed} of the ${d.covered_sent} rows it read`;
    if (floors.min_covered_addressed === undefined) report.notes.push(`${what} (no floor yet)`);
    else (d.covered_addressed >= floors.min_covered_addressed ? report.passes : report.failures).push(`${what} (at least ${floors.min_covered_addressed})`);
  }
  if (d.reference_tables === null) {
    if (floors.min_reference_tables !== undefined) report.failures.push(`Drafting client references not drafted (at least ${floors.min_reference_tables} tables)`);
  } else {
    const what = `Drafting client references as tables ${d.reference_tables}, ${d.reference_tables_cited} citing in their first row`;
    if (floors.min_reference_tables === undefined) report.notes.push(`${what} (no floor yet)`);
    else (Math.min(d.reference_tables, d.reference_tables_cited ?? 0) >= floors.min_reference_tables ? report.passes : report.failures).push(`${what} (at least ${floors.min_reference_tables})`);
  }
  report.notes.push(`Drafting: ${d.drafted} drafted, ${d.declined} declined (left out), ${d.cited} of ${d.claims} claims cited, ${pct(d.uncited_share ?? 0)} uncited.`);
}

function gateScans(report: GateReport, floors: Floors["scans"], s: ScanScore, check: (what: string, value: number | null, floor: number | undefined, most?: boolean) => void) {
  check("Scanned pages found", s.detection, floors.detection);
  if (floors.max_false_alarms !== undefined) (s.false_alarms <= floors.max_false_alarms ? report.passes : report.failures).push(`Pages of text PDFs flagged as scans ${s.false_alarms} (at most ${floors.max_false_alarms})`);
  check("Scanned pages: the buyer's words read", s.word_match, floors.word_match);
  check("Scanned pages: the buyer's numbers read", s.label_match, floors.label_match);
  check("Scanned pages: every character in a passage", s.coverage, floors.coverage);
  check("Scanned pages: passages marked as read from a scan", s.marked, floors.marked);
  check("A page too blurred to read is named, not read", s.unreadable_named, floors.unreadable_named);
  report.notes.push(`Scanned pages: the engine read ${s.confidence}% on average; the run took ${s.seconds} s.`);
}

function gatePlaces(report: GateReport, floors: Floors["places"], p: PlacesScore, check: (what: string, value: number | null, floor: number | undefined, most?: boolean) => void) {
  if (p.not_stored.length) report.warnings.push(`Places ${p.not_stored.join(", ")} ${p.not_stored.length === 1 ? "has" : "have"} no stored read, so ${p.not_stored.length === 1 ? "it is not" : "they are not"} scored. Run npx tsx scripts/eval-places.ts --live --cap 0.25, then commit evals/places/replays.`);
  if (!p.questions) return;
  check("Places the RFP's instructions give, right", p.place_accuracy, floors.place_accuracy);
  const most = (what: string, n: number, floor: number | undefined) => {
    if (floor !== undefined) (n <= floor ? report.passes : report.failures).push(`${what} ${n} (at most ${floor})`);
  };
  most("Places no instruction states", p.false_places, floors.max_false_places);
  most("Places dropped for a quote not in the instruction", p.quotes_dropped, floors.max_quotes_dropped);
}

function gateSheetMarks(report: GateReport, floors: Floors["sheet_marks"], m: SheetMarkScore, check: (what: string, value: number | null, floor: number | undefined, most?: boolean) => void) {
  if (m.not_stored.length) report.warnings.push(`Suggested marks ${m.not_stored.join(", ")} ${m.not_stored.length === 1 ? "has" : "have"} no stored read, so ${m.not_stored.length === 1 ? "it is not" : "they are not"} scored. Run npx tsx scripts/eval-sheet-marks.ts --live --cap 0.10, then commit evals/sheet-marks/replays.`);
  if (!m.rows) return;
  check("Suggested marks: the mark the answer supports", m.mark_accuracy, floors.mark_accuracy);
  if (floors.max_over_claims !== undefined) (m.over_claims <= floors.max_over_claims ? report.passes : report.failures).push(`Suggested marks that claim more than the answer ${m.over_claims} (at most ${floors.max_over_claims})`);
}
