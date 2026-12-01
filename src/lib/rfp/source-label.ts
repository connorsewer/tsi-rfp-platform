import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, requirements } from "@/lib/domain/schema";
import { fileOfRows } from "@/lib/extract/list-confirm";

/**
 * A questionnaire's "1.10" read as the number 1.1 (an older import, or a sheet stored it as a
 * number), so the label reads "1.1" between 1.09 and 1.11. Only a section that numbers its items
 * with a leading zero ("1.01" ... "1.09") does that, so only there does a one-digit label get its
 * zero back ("1.1" becomes "1.10"), and never when "1.10" is there too. An RFP outline that numbers
 * 2.1, 2.2 ... 2.12 keeps 2.1 as it is. Everything else is kept. Read-time only: the stored label
 * is left as it was.
 */
export function restoreLabels(labels: string[]): Map<string, string> {
  const zeroPadded = new Set(labels.map((l) => /^(\d+)\.0\d$/.exec(l)?.[1]).filter((m): m is string => !!m));
  const present = new Set(labels);
  return new Map(
    labels.map((l) => {
      const m = /^(\d+)\.([1-9])$/.exec(l);
      return [l, m && zeroPadded.has(m[1]) && !present.has(`${l}0`) ? `${l}0` : l] as const;
    }),
  );
}

/**
 * D-587. `restoreLabels` for each file on its own: the leading zero is a habit of one questionnaire, so a
 * workbook's 3.01 to 3.07 never turns the Word document's heading 3.2 into 3.20. Rows with no file (a person
 * added them) are one group. A label one file would restore and another would keep stays as written.
 */
export function restoreByFile(rows: readonly { label: string; file: string | null }[]): Map<string, string> {
  const groups = new Map<string | null, string[]>();
  for (const r of rows) groups.set(r.file, [...(groups.get(r.file) ?? []), r.label]);
  const out = new Map<string, string>();
  const kept = new Set<string>();
  for (const labels of groups.values())
    for (const [from, to] of restoreLabels(labels)) {
      if (from === to) kept.add(from);
      else out.set(from, to);
    }
  return new Map(rows.map((r) => [r.label, kept.has(r.label) ? r.label : (out.get(r.label) ?? r.label)] as const));
}

/**
 * The restored label for any requirement of one RFP; null stays null. Looked up by label, so a label two files
 * would repair differently stays as written (`restoreByFile`). D-587: keying it by row is its own proposal.
 */
export function labelFixer(db: Db, rfp_id: string): <T extends string | null>(label: T) => T {
  const rows = db
    .select({ requirement_id: requirements.requirement_id, label: requirements.source_label, passage_ids: requirements.passage_ids, source_reference_ids: requirements.source_reference_ids })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r): r is typeof r & { label: string } => !!r.label);
  const files = fileOfRows(db, rfp_id, rows);
  const restored = restoreByFile(rows.map((r) => ({ label: r.label, file: files.get(r.requirement_id) ?? null })));
  return <T extends string | null>(label: T) => (label ? ((restored.get(label) ?? label) as T) : label);
}

/**
 * One question as a save message names it: its label as the pages show it ("4.01"), or "#12" where
 * it has none. A toast outlives a move to the next question (Nikki, 10-26), so it says which one it
 * was about. Null for a row that isn't there.
 */
export function questionName(db: Db, requirement_id: string): string | null {
  const r = db.select({ rfp_id: requirements.rfp_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  if (!r) return null;
  return labelFixer(db, r.rfp_id)(r.label) ?? `#${r.ordinal + 1}`;
}

/**
 * The label as the RFP prints it, for the Word files: "5." and "A." keep their mark, "(b)" its
 * brackets, where the stored label is the number as a person says it ("5", "A", "b"). Read off the
 * row's first passage, so a row a person added or relabelled prints its label as stored.
 */
export function printedLabels(db: Db, rfp_id: string): (row: { requirement_id: string; source_label: string | null }) => string | null {
  const fix = labelFixer(db, rfp_id);
  const rows = db
    .select({ requirement_id: requirements.requirement_id, label: requirements.source_label, passage_ids: requirements.passage_ids })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => r.label && r.passage_ids.length);
  // A row split in two keeps the passage on both halves.
  const first = new Map<string, typeof rows>();
  for (const r of rows) first.set(r.passage_ids[0], [...(first.get(r.passage_ids[0]) ?? []), r]);
  const marks = new Map<string, string>();
  const ids = [...first.keys()];
  for (let i = 0; i < ids.length; i += 500) {
    const passages = db
      .select({ passage_id: document_passages.passage_id, text: document_passages.text, body_start: document_passages.body_start, label: document_passages.label })
      .from(document_passages)
      .where(inArray(document_passages.passage_id, ids.slice(i, i + 500)))
      .all();
    for (const p of passages) {
      const printed = p.text.slice(0, p.body_start).trim();
      for (const r of first.get(p.passage_id)!) if (p.label === r.label && markedForm(r.label!).test(printed)) marks.set(r.requirement_id, printed);
    }
  }
  return (row) => {
    const label = fix(row.source_label);
    const printed = label && marks.get(row.requirement_id);
    return printed && row.source_label ? printed.replace(row.source_label, label) : label;
  };
}

/** "5" printed as "5.", "5)", "(5)" or "5:"; nothing else in front or behind. */
function markedForm(label: string): RegExp {
  const l = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^(?:\\(${l}\\)|${l}[.):])$`);
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Labels in number order: "1.2" before "1.10". The Requirements list's own compare. */
export const compareLabels = (a: string, b: string) => collator.compare(a, b);

/**
 * Questionnaire order by label: "1.2" before "1.10", Section 2 before Section 3, whatever order the
 * sheets were read in. Rows without a label keep their place after the labelled ones.
 */
export function byLabel<T>(rows: T[], label: (row: T) => string | null, ordinal: (row: T) => number): T[] {
  return [...rows].sort((a, b) => {
    const x = label(a);
    const y = label(b);
    if (x && y) return collator.compare(x, y) || ordinal(a) - ordinal(b);
    if (x || y) return x ? -1 : 1;
    return ordinal(a) - ordinal(b);
  });
}
