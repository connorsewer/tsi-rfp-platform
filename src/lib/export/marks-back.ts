import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { rowNamesFor } from "@/lib/extract/row-name";
import type { ExcelBackSummary } from "./excel-back";
import { markWord, type SheetMark } from "./sheet-mark-words";

/** D-593: one mark a person changed in the Excel copy, as the review page shows it, with the row's mark in Signet now. */
export interface MarkBackView {
  requirement_id: string;
  label: string;
  sheet: string;
  cell: string;
  mark: SheetMark;
  /** The mark's words in the buyer's file. */
  word: string;
  /** The row's mark in Signet now, and its words. */
  now: SheetMark | null;
  now_word: string | null;
  /** Someone chose a mark in Signet after the copy was made, so both changed. */
  changed_since: boolean;
}

/** The marks a copy brought back, read against each row as it is now. A row removed since, or whose marks are gone, is left out. */
export function marksBackView(db: Db, rfp_id: string, excel: ExcelBackSummary): MarkBackView[] {
  const marks = excel.marks ?? [];
  if (!marks.length) return [];
  const ids = marks.map((m) => m.requirement_id);
  const rows = new Map(db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), inArray(requirements.requirement_id, ids))).all().map((r) => [r.requirement_id, r]));
  const names = rowNamesFor(db, ids);
  return marks.flatMap((m) => {
    const r = rows.get(m.requirement_id);
    const slot = r?.answer_slot?.marks;
    if (!r || !slot || !slot[m.mark]) return [];
    return [{
      requirement_id: m.requirement_id,
      label: names.get(m.requirement_id) ?? r.source_label ?? "This question",
      sheet: m.sheet,
      cell: m.cell,
      mark: m.mark,
      word: markWord(slot, m.mark),
      now: r.sheet_mark,
      now_word: r.sheet_mark ? markWord(slot, r.sheet_mark) : null,
      changed_since: r.sheet_mark !== m.base,
    }];
  });
}
