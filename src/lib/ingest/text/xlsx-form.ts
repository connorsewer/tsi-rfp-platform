import type ExcelJS from "exceljs";
import { cellText, columnShown } from "./workbook";

/**
 * D-592. A form table on a sheet: each label sits in a cell and its answer goes in the cell to its right, often
 * two or more pairs side by side on one row (a health system's vendor profile: "Vendor Legal Company Name" |
 * "[Vendor to Fill]" | "Corporate Headquarters Location" | "[Vendor to Fill]"). Each pair is one question with
 * its own answer cell, never one question per row. The passage reader cuts such a row into one passage per pair,
 * and the requirement read gives each pair's question the cell beside its label, so both read the form the same way.
 *
 * Only rows a form explains are read as one: every word on the row is a label or a placeholder beside a label, the
 * pairs sit next to each other with no empty cell between them,
 * at least two rows in a row share the same label columns, and either the labels stand side by side (two or more
 * per row) or every answer cell holds the buyer's placeholder. A questionnaire's "question | empty answer" rows
 * are none of these, so `sheetLayout` keeps reading them.
 */
export interface FormPair {
  row: number;
  /** The label's column and the answer cell's column, from 1. */
  label_col: number;
  value_col: number;
  /** The label in the buyer's words. */
  label: string;
}

/** The buyer's mark for a cell the bidder fills: "[Vendor to Fill]", "<insert>", "____", "Vendor to complete", "TBD". */
const PLACEHOLDER =
  /^\s*(\[[^\]]{1,60}\]|<[^>]{1,60}>|\{[^}]{1,60}\}|_{3,}|\.{4,}|(?:(?:the\s+)?(?:vendor|bidder|proponent|respondent|supplier|offeror|contractor)\s+to\s+(?:fill|complete|provide|enter|insert)(?:\s+in)?)|to\s+be\s+(?:filled|completed|provided)(?:\s+(?:in\s+)?by\s+(?:the\s+)?(?:vendor|bidder|proponent|respondent|supplier|offeror|contractor))?|tbd|insert\s+[^.]{1,40})\s*$/i;

export const isPlaceholder = (text: string) => PLACEHOLDER.test(text);

/** A label is a short line of the buyer's words: not a placeholder, a formula, a bare number or a date. */
function isLabel(cell: ExcelJS.Cell, text: string): boolean {
  if (cell.formula || /^\s*=/.test(text)) return false;
  const v = cell.value;
  if (typeof v === "number" || v instanceof Date || typeof v === "boolean") return false;
  const t = text.trim();
  return t.length > 0 && t.length <= 150 && /\p{L}/u.test(t) && !isPlaceholder(t);
}

interface RowRead {
  row: number;
  pairs: Array<FormPair & { placeholder: boolean }>;
}

/** One row as a form reads it, or null when some words on it are neither a label nor a placeholder beside one. */
function formRow(sheet: ExcelJS.Worksheet, rowNumber: number, maxCol: number): RowRead | null {
  const row = sheet.getRow(rowNumber);
  if (row.hidden) return null;
  const cells: Array<{ col: number; last: number; cell: ExcelJS.Cell; text: string }> = [];
  // One column past the last: a blank answer column at the sheet's right edge holds no cell yet.
  for (let col = 1; col <= maxCol + 1; col++) {
    if (!columnShown(sheet, col)) continue;
    const cell = row.getCell(col);
    if (cell.isMerged && cell.master !== cell) continue;
    // A merged label runs across columns: the cell beside it is the one after the merge.
    let last = col;
    while (last <= maxCol && row.getCell(last + 1).isMerged && row.getCell(last + 1).master === cell) last++;
    cells.push({ col, last, cell, text: cellText(cell).replace(/\s+/g, " ").trim() });
  }
  const pairs: RowRead["pairs"] = [];
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (!c.text) continue;
    // The pairs tile the row: the next label starts right after the last answer cell. A gap means the words
    // across it belong together ("Questionnaire Name:" … "Bidder Contact Information"), not to two pairs.
    const prev = pairs.at(-1);
    if (prev && c.col !== prev.value_col + 1) return null;
    const beside = cells[i + 1];
    if (!beside || beside.col !== c.last + 1 || !isLabel(c.cell, c.text)) return null;
    if (beside.text && !isPlaceholder(beside.text)) return null;
    pairs.push({ row: rowNumber, label_col: c.col, value_col: beside.col, label: c.text, placeholder: !!beside.text });
    i++;
  }
  return pairs.length ? { row: rowNumber, pairs } : null;
}

/** The sheet's form pairs, in reading order: row by row, left to right. */
export function sheetForm(sheet: ExcelJS.Worksheet): FormPair[] {
  const maxCol = sheet.columnCount;
  if (maxCol < 2) return [];
  // The rows with words, each read as a form row or not.
  const rows: Array<RowRead | null> = [];
  sheet.eachRow((row, n) => {
    if (row.hidden) return;
    let words = false;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      if (!words && columnShown(sheet, col) && cellText(cell).trim()) words = true;
    });
    if (words) rows.push(formRow(sheet, n, maxCol));
  });
  const out: FormPair[] = [];
  const flush = (block: RowRead[]) => {
    if (block.length < 2) return;
    const sideBySide = block[0].pairs.length >= 2;
    const marked = block.every((r) => r.pairs.every((p) => p.placeholder));
    if (!sideBySide && !marked) return;
    for (const r of block) for (const { placeholder: _, ...p } of r.pairs) out.push(p);
  };
  // A block is the form rows next to each other (among the rows with words) that share their label columns.
  let block: RowRead[] = [];
  const key = (r: RowRead) => r.pairs.map((p) => `${p.label_col}:${p.value_col}`).join(",");
  for (const r of rows) {
    if (r && block.length && key(r) === key(block[0])) {
      block.push(r);
      continue;
    }
    flush(block);
    block = r ? [r] : [];
  }
  flush(block);
  return out;
}
