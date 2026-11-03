import { headingPaths, headingWords } from "@/lib/extract/outline";
import type { requirements } from "@/lib/domain/schema";

type Row = typeof requirements.$inferSelect;

/** The row a whole file goes as, when it wasn't read for requirements, and a section with nothing to decide (D-312). */
export const wholeFileText = (title: string) => `Accept "${title}" as written.`;

/**
 * D-312: the rows a section send added, by id, with their heading's words: an unnumbered instruction
 * whose own heading reads the same as its "Accept <heading> as written" (a whole file's row never does).
 */
export function sectionGates<T extends Row>(rows: T[], label: (h: T) => string | null): Map<string, string> {
  const paths = headingPaths(rows);
  const found = new Map<string, string>();
  for (const r of rows) {
    if (r.kind !== "instruction" || r.source_label) continue;
    const h = paths.get(r.requirement_id)?.at(-1);
    const words = h ? headingWords(h, label) : null;
    if (words && r.requirement_text === wholeFileText(words)) found.set(r.requirement_id, words);
  }
  return found;
}
