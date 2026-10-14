import type { Db } from "@/lib/domain/db";
import { inDocumentOrder, isHeading } from "@/lib/extract/outline";
import { labelFixer } from "@/lib/rfp/source-label";

/**
 * D-208. A lead-in: the RFP's own words between a heading and the first question under it
 * ("I have read the contract terms and: 1. agree… 2. am attaching…"). The question makes sense
 * only with them, so Draft's Document, the expert links and Answers show them above it, read
 * only. They are never answered, never exported and never drafted from; boilerplate stays out of
 * the response. Words after a question belong to nothing here.
 */

export interface LeadIn {
  requirement_id: string;
  label: string | null;
  text: string;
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
  for (const r of rows) {
    if (isHeading(r)) {
      run = [];
      open = true;
    } else if (r.kind === "question") {
      if (open && run.length) out.set(r.requirement_id, trim(run));
      run = [];
      open = false;
    } else if (open && (r.kind === "boilerplate" || r.kind === "instruction") && r.requirement_text.trim()) {
      run.push({ requirement_id: r.requirement_id, label: label(r.source_label), text: r.requirement_text.trim() });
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
  return leadIns(inDocumentOrder(db, rfp_id), labelFixer(db, rfp_id)).get(requirement_id) ?? [];
}
