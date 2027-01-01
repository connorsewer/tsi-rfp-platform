import type { Db } from "@/lib/domain/db";
import { keptAtOutline } from "@/lib/domain/revisions";
import { inDocumentOrder, isHeading } from "@/lib/extract/outline";
import { labelFixer } from "@/lib/rfp/source-label";
import { rowsAsWords } from "@/lib/text/rich";

/**
 * D-208. A lead-in: the RFP's own words between a heading and the first question under it
 * ("I have read the contract terms and: 1. agree… 2. am attaching…"). The question makes sense
 * only with them, so Draft's Document, the expert links and Answers show them above it, read
 * only. They are never answered, never exported and never drafted from; boilerplate stays out of
 * the response. Words after a question belong to nothing here.
 *
 * D-221. A row a person marks Lead-in ("The Contractor shall:") is different: it is part of the
 * response, word for word, above the bullets it introduces. It governs every question after it
 * until the next heading or the next lead-in, so each of those shows it, and the Document and every
 * export write it once, above the first of them. It is never answered and never on the matrix.
 */

/** D-221: the kind a person marks a lead-in that goes into the response. */
export const LEAD_IN = "lead_in";

export interface LeadIn {
  requirement_id: string;
  label: string | null;
  text: string;
  /** D-221: a row marked Lead-in, which the Document writes as part of the response. */
  marked?: boolean;
}

interface Row {
  requirement_id: string;
  kind: string;
  requirement_text: string;
  source_label: string | null;
}

const MAX_ROWS = 6;
const MAX_CHARS = 1500;

/** The lead-in of each question that has one, from the rows in document order. Removed rows are already out. */
export function leadIns(rows: readonly Row[], label: (raw: string | null) => string | null = (l) => l): Map<string, LeadIn[]> {
  const out = new Map<string, LeadIn[]>();
  let run: LeadIn[] = [];
  let open = false;
  let marked: LeadIn | null = null;
  for (const r of rows) {
    if (isHeading(r)) {
      run = [];
      open = true;
      marked = null;
    } else if (r.kind === LEAD_IN) {
      if (r.requirement_text.trim()) marked = { requirement_id: r.requirement_id, label: label(r.source_label), text: rowsAsWords(r.requirement_text).trim(), marked: true };
    } else if (r.kind === "question") {
      const lead = [...(open ? trim(run) : []), ...(marked ? [marked] : [])];
      if (lead.length) out.set(r.requirement_id, lead);
      run = [];
      open = false;
    } else if (open && (r.kind === "boilerplate" || r.kind === "instruction") && r.requirement_text.trim()) {
      run.push({ requirement_id: r.requirement_id, label: label(r.source_label), text: rowsAsWords(r.requirement_text).trim() });
    }
  }
  return out;
}

/** The rows nearest the question, within the caps; a single row over the cap is cut short. */
function trim(run: LeadIn[]): LeadIn[] {
  const kept: LeadIn[] = [];
  let chars = 0;
  for (const row of run.slice(-MAX_ROWS).reverse()) {
    if (kept.length && chars + row.text.length > MAX_CHARS) break;
    kept.unshift(row.text.length > MAX_CHARS ? { ...row, text: `${row.text.slice(0, MAX_CHARS).trimEnd()}…` } : row);
    chars += row.text.length;
  }
  return kept;
}

/** One question's lead-in, for a page that shows a single question (an expert's link, Answers). */
export function leadInOf(db: Db, rfp_id: string, requirement_id: string): LeadIn[] {
  return keptAtOutline(db, "lead_ins", rfp_id, () => leadIns(inDocumentOrder(db, rfp_id), labelFixer(db, rfp_id))).get(requirement_id) ?? [];
}

/**
 * D-221. The marked lead-in to write above a question, once: the first time a question it governs
 * comes up. `written` carries the ones already written, as `headingsToWrite` carries headings.
 */
export function leadInToWrite(leads: ReadonlyMap<string, LeadIn[]>, requirement_id: string, written: Set<string>): LeadIn | null {
  const lead = leads.get(requirement_id)?.find((l) => l.marked);
  if (!lead || written.has(lead.requirement_id)) return null;
  written.add(lead.requirement_id);
  return lead;
}
