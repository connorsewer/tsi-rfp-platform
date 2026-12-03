import { z } from "zod";
import { contentWords } from "@/lib/draft/sentences";

/**
 * How much of an RFP requirement extraction (the passages read, AI-TASK-036 and 037) finds. A case is a
 * folder under `evals/extraction/` with the RFP's files and a `labels.json` a person wrote: every
 * requirement, question and form a proposal team would need to act on, in the RFP's own words.
 *
 *   {
 *     "name": "City of Regina RFP-2026-41",
 *     "source": "made-up test RFP",
 *     "files": { "Regina-RFP-2026-41.docx": "solicitation" },
 *     "requirements": [
 *       { "id": "M-1", "text": "licensed as a collection agency under The Collection Agents Act of Saskatchewan", "mandatory": true },
 *       { "id": "form-pricing", "text": "pricing form", "form": true },
 *       { "id": "late", "text": "Late proposals will not be accepted", "optional": true }
 *     ]
 *   }
 *
 * `files` is optional: a workbook counts as the questionnaire and anything else as the
 * solicitation. `mandatory` marks a pass/fail requirement, `form` a document or form to submit
 * (found in the requirements or in the required artifacts), and `optional` a line the extractor
 * may list or leave out (a date, context) without it counting either way.
 *
 * Parsing step 2 adds two optional fields for the exact match: `label`, the number the buyer printed
 * in front of it ("1.1.1"; null when it has none), and `kind`, what the list should call it
 * (question, instruction, boilerplate or heading). A label is matched exactly when a row starts with
 * its words, in order (words the label leaves out may sit between), and carries its label and kind.
 */

const ExtractionLabelSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(3),
  mandatory: z.boolean().optional(),
  form: z.boolean().optional(),
  optional: z.boolean().optional(),
  label: z.string().min(1).nullable().optional(),
  kind: z.enum(["question", "instruction", "lead_in", "boilerplate", "heading"]).optional(),
});
export type ExtractionLabel = z.infer<typeof ExtractionLabelSchema>;

const ExtractionCaseSchema = z.object({
  name: z.string().min(1),
  source: z.string().optional(),
  files: z.record(z.string(), z.string()).optional(),
  requirements: z.array(ExtractionLabelSchema).min(1),
});
export type ExtractionCase = z.infer<typeof ExtractionCaseSchema>;

/** Reads a case's labels.json, with every problem named, and ids checked for repeats. */
export function parseCaseLabels(json: string, where = "labels.json"): ExtractionCase {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new Error(`${where} is not JSON: ${(err as Error).message}`);
  }
  const parsed = ExtractionCaseSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${where}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(top)"} ${i.message}`).join("; ")}`);
  const seen = new Set<string>();
  for (const r of parsed.data.requirements) {
    if (seen.has(r.id)) throw new Error(`${where}: the id "${r.id}" is used twice`);
    seen.add(r.id);
  }
  return parsed.data;
}

/** One row the extractor wrote: a requirement, or a required artifact (a form or document to submit). */
export interface ExtractedItem {
  ref: string;
  text: string;
  source_label?: string | null;
  kind: string;
  parent_ref?: string | null;
  artifact?: boolean;
  /** The two reads differed on whether it is a question, so it waits for a person (parsing step 2). */
  to_confirm?: boolean;
}

/** Share of a label's content words found in a row. Plurals count as the singular. */
export function coverage(label: string, text: string): number {
  const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  const want = [...new Set(contentWords(label).map(stem))];
  if (!want.length) return 0;
  const have = new Set(contentWords(text).map(stem));
  return want.filter((w) => have.has(w)).length / want.length;
}

/** At or above this share of a label's words, a row counts as that requirement. */
const MATCH_AT = 0.6;
/** A row carrying the label's own id (4.1) needs only this share. */
const MATCH_WITH_ID = 0.3;

/**
 * A label no single row reaches can be reached by a run of adjacent rows under one heading that
 * together carry its words: a line the source itself breaks in two (the deadline on one line, the
 * method on the next) read as two rows. Each row in the run must carry at least this share alone.
 */
const JOINT_PART_AT = 0.3;

/** The rows precision reads and joint runs are made of: requirement rows, not artifacts, headings or boilerplate. */
const counts = (i: ExtractedItem) => !i.artifact && i.kind !== "boilerplate" && i.kind !== "lead_in" && i.kind !== "heading";

const sameId = (a: string | null | undefined, b: string) => !!a && a.trim().replace(/[.):]+$/, "").toLowerCase() === b.trim().toLowerCase();

function score(label: ExtractionLabel, item: ExtractedItem): number {
  const c = coverage(label.text, item.text);
  return c >= MATCH_AT || (sameId(item.source_label, label.id) && c >= MATCH_WITH_ID) ? c : 0;
}

/** Words in order, lower case, punctuation aside: what an exact match compares. */
const wordsOf = (s: string) => s.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}$%]+/gu) ?? [];

/**
 * Parsing step 2. The row is the label's requirement in the RFP's own words: it starts with the
 * label's first word and holds every one of its words in order, and it carries the buyer's number
 * and the kind the label names (each only when the label gives it). Pure.
 */
export function exactMatch(label: ExtractionLabel, item: ExtractedItem): boolean {
  if (item.artifact) return false;
  const want = wordsOf(label.text);
  const have = wordsOf(item.text);
  if (!want.length || have[0] !== want[0]) return false;
  let i = 0;
  for (const w of have) if (w === want[i] && ++i === want.length) break;
  if (i < want.length) return false;
  const number = item.source_label ? item.source_label.trim().replace(/[.):]+$/, "") : null;
  if (label.label !== undefined && number !== label.label) return false;
  return label.kind === undefined || item.kind === label.kind;
}

export interface CaseScore {
  labeled: number;
  /** Labels a row matches exactly: the RFP's words, the buyer's number and the kind (`exactMatch`). */
  exact: { labeled: number; found: number; missed: ExtractionLabel[] };
  exact_match: number | null;
  found: number;
  mandatory: { labeled: number; found: number };
  forms: { labeled: number; found: number };
  /** Requirement rows written, boilerplate aside. */
  rows: number;
  /** Rows that match a labeled requirement (including optional ones). */
  rows_matched: number;
  /** Rows that match a requirement another row already covers. Counted as matched. */
  repeats: number;
  /** Rows under a parent that matched: the parts of a split question. Counted as matched. */
  parts: number;
  /** Rows that found a label only together, as adjacent rows (JOINT_PART_AT). Counted as matched. */
  joined: number;
  recall: number;
  mandatory_recall: number | null;
  form_recall: number | null;
  precision: number | null;
  missed: ExtractionLabel[];
  /** Rows that match no label: noise, or a requirement the labels lack. */
  extra: ExtractedItem[];
  /** label id -> the row that found it. */
  matches: Record<string, string>;
}

/**
 * Scores what the extractor wrote against a case's labels. Each label is found by at most one
 * row (counted labels first, then best matches first), so one row covering two requirements finds one of them. Precision
 * reads only requirement rows: artifacts repeat forms the requirements already list.
 */
export function scoreExtraction(labels: ExtractionLabel[], items: ExtractedItem[]): CaseScore {
  const pairs: Array<{ label: ExtractionLabel; item: ExtractedItem; s: number }> = [];
  for (const label of labels) {
    for (const item of items) {
      if (item.artifact && !label.form) continue;
      const s = score(label, item);
      if (s > 0) pairs.push({ label, item, s });
    }
  }
  // A counted label picks before an optional one: a passage that carries both ("Proposals must be
  // submitted through SaskTenders. Late proposals will not be accepted.") finds the one that counts.
  pairs.sort((a, b) => Number(!!a.label.optional) - Number(!!b.label.optional) || b.s - a.s || Number(!!a.item.artifact) - Number(!!b.item.artifact));
  const matches: Record<string, string> = {};
  const used = new Set<string>();
  for (const p of pairs) {
    if (matches[p.label.id] || used.has(p.item.ref)) continue;
    matches[p.label.id] = p.item.ref;
    used.add(p.item.ref);
  }
  const joined = joinAdjacent(labels, items, matches, used);

  const counted = labels.filter((l) => !l.optional);
  const found = counted.filter((l) => matches[l.id]);
  const mandatory = counted.filter((l) => l.mandatory);
  const forms = counted.filter((l) => l.form);

  const rows = items.filter(counts);
  const anyMatch = new Set([...pairs.map((p) => p.item.ref), ...joined]);
  const repeats = rows.filter((r) => !used.has(r.ref) && anyMatch.has(r.ref));
  const matchedRefs = new Set(rows.filter((r) => anyMatch.has(r.ref)).map((r) => r.ref));
  const parts = rows.filter((r) => !matchedRefs.has(r.ref) && r.parent_ref && matchedRefs.has(r.parent_ref));
  const extra = rows.filter((r) => !matchedRefs.has(r.ref) && !parts.includes(r));
  const share = (n: number, d: number) => (d ? n / d : null);

  const exactMissed = counted.filter((l) => !items.some((i) => exactMatch(l, i)));
  return {
    labeled: counted.length,
    exact: { labeled: counted.length, found: counted.length - exactMissed.length, missed: exactMissed },
    exact_match: share(counted.length - exactMissed.length, counted.length),
    found: found.length,
    mandatory: { labeled: mandatory.length, found: mandatory.filter((l) => matches[l.id]).length },
    forms: { labeled: forms.length, found: forms.filter((l) => matches[l.id]).length },
    rows: rows.length,
    rows_matched: rows.length - extra.length,
    repeats: repeats.length,
    parts: parts.length,
    joined: joined.length,
    recall: share(found.length, counted.length) ?? 0,
    mandatory_recall: share(mandatory.filter((l) => matches[l.id]).length, mandatory.length),
    form_recall: share(forms.filter((l) => matches[l.id]).length, forms.length),
    precision: share(rows.length - extra.length, rows.length),
    missed: counted.filter((l) => !matches[l.id]),
    extra,
    matches,
  };
}

/** Adds cases up: every label and every row counts once, whichever RFP it came from. */
/**
 * For each label still unfound, the shortest run of unused adjacent rows under one parent, each
 * carrying JOINT_PART_AT of it, whose words together reach MATCH_AT. The run's first row finds the
 * label; every row in it counts as matched. Returns the refs of the rows so used.
 */
function joinAdjacent(labels: ExtractionLabel[], items: ExtractedItem[], matches: Record<string, string>, used: Set<string>): string[] {
  const rows = items.filter(counts);
  const joined: string[] = [];
  for (const label of labels) {
    if (matches[label.id]) continue;
    const part = (i: number) => !used.has(rows[i].ref) && coverage(label.text, rows[i].text) >= JOINT_PART_AT;
    let best: number[] | null = null;
    for (let start = 0; start < rows.length; start++) {
      if (!part(start)) continue;
      const run = [start];
      for (let next = start + 1; next < rows.length && part(next) && (rows[next].parent_ref ?? null) === (rows[start].parent_ref ?? null); next++) {
        run.push(next);
        if (coverage(label.text, run.map((i) => rows[i].text).join(" ")) >= MATCH_AT) {
          if (!best || run.length < best.length) best = [...run];
          break;
        }
      }
    }
    if (!best) continue;
    matches[label.id] = rows[best[0]].ref;
    for (const i of best) {
      used.add(rows[i].ref);
      joined.push(rows[i].ref);
    }
  }
  return joined;
}

export function totalScore(scores: CaseScore[]): Pick<CaseScore, "labeled" | "found" | "mandatory" | "forms" | "rows" | "rows_matched"> & { recall: number; mandatory_recall: number | null; form_recall: number | null; precision: number | null } {
  const sum = (f: (s: CaseScore) => number) => scores.reduce((n, s) => n + f(s), 0);
  const t = {
    labeled: sum((s) => s.labeled),
    found: sum((s) => s.found),
    mandatory: { labeled: sum((s) => s.mandatory.labeled), found: sum((s) => s.mandatory.found) },
    forms: { labeled: sum((s) => s.forms.labeled), found: sum((s) => s.forms.found) },
    rows: sum((s) => s.rows),
    rows_matched: sum((s) => s.rows_matched),
  };
  const share = (n: number, d: number) => (d ? n / d : null);
  return { ...t, recall: share(t.found, t.labeled) ?? 0, mandatory_recall: share(t.mandatory.found, t.mandatory.labeled), form_recall: share(t.forms.found, t.forms.labeled), precision: share(t.rows_matched, t.rows) };
}

/** D-526: the counts a real bid's own floors are set on: what one label (or, for precision, one row) is out of. */
export function caseCounts(s: CaseScore): { all: number; mandatory: number; forms: number; exact: number; rows: number } {
  return { all: s.labeled, mandatory: s.mandatory.labeled, forms: s.forms.labeled, exact: s.exact.labeled, rows: s.rows };
}

/** D-526: what a bid's own floors read off a score. Exact match only on a case with a PDF, as the shared floor holds it. */
export function caseMetrics(s: CaseScore, pdf: boolean): { recall: number; mandatory_recall: number | null; form_recall: number | null; precision: number | null; exact_match: number | null } {
  return { recall: s.recall, mandatory_recall: s.mandatory_recall, form_recall: s.form_recall, precision: s.precision, exact_match: pdf ? s.exact_match : null };
}
