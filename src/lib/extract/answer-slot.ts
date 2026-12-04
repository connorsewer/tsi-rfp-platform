import type { requirements } from "@/lib/domain/schema";
import type { PassageSpan } from "@/lib/ingest/passages/types";
import { columnLetter } from "@/lib/ingest/text/workbook";
import type { QuestionnaireLayout } from "@/lib/ingest/text/xlsx";
import type { FormPair } from "@/lib/ingest/text/xlsx-form";

export type AnswerSlot = NonNullable<(typeof requirements.$inferSelect)["answer_slot"]>;

/** How a workbook's sheets say where answers go: its questionnaire layouts, and its form tables' label and answer cells (D-592). */
export interface SheetReading {
  layouts: QuestionnaireLayout[];
  forms: Array<{ sheet: string } & FormPair>;
}

export const NO_SHEETS: SheetReading = { layouts: [], forms: [] };

export const readsSheets = (s: SheetReading) => s.layouts.length > 0 || s.forms.length > 0;

/** What a row's passages say about where they are: the reader's locator ("Sheet1 row 12") and its anchor. */
export interface SlotSource {
  locator: string;
  anchor?: PassageSpan[] | null;
}

/**
 * Where a row's answer goes in the buyer's workbook. A form pair's question takes the cell beside its label
 * (D-592), unless it is the only label on its row and a questionnaire layout reads that row. Else a questionnaire row takes its sheet's answer column. The sheet is the one the row was read
 * from: a row of a sheet with no layout gets no cell, never the cell of another sheet's row with the same number.
 * Only a bare "row 12" label, naming no sheet, takes the layout of a workbook that has one.
 */
export function answerSlotFor(sources: SlotSource[], label: string | null, sheets: SheetReading, checksum: string | null): AnswerSlot | null {
  const { layouts, forms } = sheets;
  for (const s of sources) {
    for (const span of s.anchor ?? []) {
      if (!("sheet" in span)) continue;
      const pair = forms.find((f) => f.sheet === span.sheet && f.row === span.row && span.cols.includes(f.label_col));
      // A row with one label is a form's only where no questionnaire reads it: its layout knows the answer column ("[Select]" may mark a Yes/No column).
      const alone = pair && forms.filter((f) => f.sheet === pair.sheet && f.row === pair.row).length === 1;
      if (pair && alone && layouts.some((l) => l.sheet === pair.sheet && l.question_rows.includes(pair.row))) continue;
      if (pair) return { sheet: pair.sheet, cell: `${columnLetter(pair.value_col)}${pair.row}`, ...(checksum ? { checksum } : {}), label: pair.label };
    }
  }
  if (layouts.length === 0) return null;
  const candidates = [...sources.map((s) => ({ text: s.locator, anchor: s.anchor })), ...(label ? [{ text: label, anchor: null }] : [])];
  for (const candidate of candidates) {
    const at = placeOf(candidate.text, candidate.anchor);
    if (!at) continue;
    // Exact: the locator and the layout both carry the sheet's own name. A loose match (the old includes()) gave "Sheet1 row 2" to "Sheet10".
    const layout = at.sheet !== null ? layouts.find((l) => l.sheet === at.sheet) : layouts.length === 1 ? layouts[0] : null;
    if (!layout || !layout.answer_column_letter) continue;
    const row = at.row;
    if (!layout.question_rows.includes(row)) continue;
    // D-451: the slot names the exact file it was read from, so a fill of any other copy refuses.
    // D-451: the row's X cells, where the sheet has the buyer's mark columns.
    const m = layout.mark_columns;
    const marks = m
      ? { ...(m.partial ? { partial: `${m.partial}${row}` } : {}), fully: `${m.fully}${row}`, no: `${m.no}${row}`, ...(m.cost ? { cost: `${m.cost}${row}`, cost_label: m.cost_label } : {}), ...(m.words ? { words: m.words } : {}), ...(m.one_cell ? { one_cell: true as const } : {}) }
      : null;
    // D-563: a grid's other columns and any field beside the answer, each under the buyer's header; a plain row has none.
    // A cell that already holds the buyer's words on this row is theirs, never a field.
    const fields = layout.field_columns.filter((f) => !f.held.includes(row)).map((f) => ({ cell: `${f.letter}${row}`, label: f.label }));
    return {
      sheet: layout.sheet,
      cell: `${layout.answer_column_letter}${row}`,
      ...(checksum ? { checksum } : {}),
      ...(marks ? { marks } : {}),
      ...(fields.length && layout.answer_label ? { label: layout.answer_label } : {}),
      ...(fields.length ? { fields } : {}),
    };
  }
  return null;
}

/**
 * A slot with the marks one read of the file found in place of its own, or with none. Marks are cells of exact bytes, so
 * they carry that read's checksum: Export writes a mark only into the file it was read from (D-451). A slot left with no
 * marks keeps no checksum, so its cell is checked as a person's cell is, by its row's words.
 */
export function withMarks(slot: AnswerSlot, marks: AnswerSlot["marks"] | null, checksum: string | null): AnswerSlot {
  const { marks: _old, checksum: _was, ...rest } = slot;
  return marks ? { ...rest, ...(checksum ? { checksum } : {}), marks } : rest;
}

/**
 * D-593: the buyer's mark cells for the row of an answer cell a person chose (D-561), from this read of the sheet.
 * The marks are the buyer's columns, not part of the person's choice, so a hand-set cell gains them as a read one does.
 * Null when the cell is not in a questionnaire's answer column, or its row has no marks.
 */
export function marksForCell(sheets: SheetReading, sheet: string, cell: string): AnswerSlot["marks"] | null {
  const at = /^[A-Z]+(\d+)$/.exec(cell);
  if (!at) return null;
  const slot = answerSlotFor([{ locator: `${sheet} row ${at[1]}` }], null, { layouts: sheets.layouts, forms: [] }, null);
  return slot?.sheet === sheet && slot.cell === cell ? (slot.marks ?? null) : null;
}

/**
 * The sheet and row a passage names: its anchor when it has one, else its locator ("Mandatory Requirements row 12";
 * the sheet is everything before " row N"). A bare "row 12" names no sheet (null).
 */
function placeOf(text: string, anchor: PassageSpan[] | null | undefined): { sheet: string | null; row: number } | null {
  const span = (anchor ?? []).find((a): a is Extract<PassageSpan, { sheet: string }> => "sheet" in a);
  if (span) return { sheet: span.sheet, row: span.row };
  const m = /^(.*?)\s*\brow\s*(\d+)\b/i.exec(text.trim());
  if (!m) return null;
  return { sheet: m[1].trim() || null, row: Number(m[2]) };
}
