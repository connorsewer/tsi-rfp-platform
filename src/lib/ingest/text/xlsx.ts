import type ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import type { ExtractedChunk } from "./types";
import { columnLetter, openWorkbook, shownCells, shownText } from "./workbook";


export interface XlsxExtractionResult {
  chunks: ExtractedChunk[];
}

/** One chunk per row with words, as Excel shows the workbook (D-461): hidden sheets, rows and columns are left out. */
export async function extractXlsxText(filePath: string): Promise<XlsxExtractionResult> {
  const { sheets } = await openWorkbook(filePath);
  const chunks: ExtractedChunk[] = [];
  for (const sheet of sheets) {
    sheet.eachRow((row, rowNumber) => {
      const cells = shownCells(sheet, row);
      if (!cells.length) return;
      const text = cells.map((c) => `${columnLetter(c.col)}: ${c.text}`).join(" | ");
      chunks.push({
        ordinal: chunks.length,
        locator_type: "row",
        locator_value: `${sheet.name} row ${rowNumber}`,
        text,
        char_count: text.length,
      });
    });
  }
  return { chunks };
}

export interface QuestionnaireLayout {
  sheet: string;
  header_row: number;
  header: string[];
  id_column: number | null;
  question_column: number;
  question_column_letter: string;
  /** Narrative answer slot ("Proponent Substantiation", "Response", "Answer"). */
  answer_column: number | null;
  answer_column_letter: string | null;
  /**
   * How the answer column was found: by its header's words, the only answer header left once the
   * question, yes/no, option and mark columns are out ("header"); by its header when another column's
   * header could name the answer too ("header_ambiguous": a buyer's "Required Evidence" beside TSI's
   * "Vendor Comments"); or as the first mostly empty column ("empty", right for a blank questionnaire,
   * never for a filled one).
   */
  answer_by: "header" | "header_ambiguous" | "empty" | null;
  /** Short-form slot ("Proponent Response (Yes/No)", "Fully Meets"), when the sheet has one. */
  yes_no_column: number | null;
  /** 1-based rows that hold a question (have an id or question text and are not a merged section heading). */
  question_rows: number[];
  /**
   * D-451: the buyer's X columns (NJNG: "YES (PARTIAL)", "YES (FULLY)", "NO", and "ADDITIONAL COST"), as
   * column letters. Only when the header has all three of partial, fully and no; cost only when it has one.
   */
  mark_columns: MarkColumns | null;
  row_count: number;
}

/** Column letters, plus the cost column's header in the buyer's own words, which Draft shows as its label. */
export interface MarkColumns { partial: string; fully: string; no: string; cost?: string; cost_label?: string }

const MARK_PARTIAL = /^yes\b.*\bpartial(ly)?\b/i;
const MARK_FULLY = /^yes\b.*\bfully\b/i;
// "NO" exactly: "No." heads an item number column (ID_HEADER), never a mark.
const MARK_NO = /^no$/i;
const MARK_COST = /^additional\s+costs?\b/i;

/** D-451: the exactly-one set of X columns on a header row, and the optional additional cost column. Each must be one column only. */
export function markColumns(header: string[]): MarkColumns | null {
  const words = (h: string) => h.replace(/\s+/g, " ").trim();
  const at = (re: RegExp) => {
    const found = header.flatMap((h, i) => (re.test(words(h)) ? [i + 1] : []));
    return found.length === 1 ? found[0] : null;
  };
  const one = (re: RegExp) => {
    const c = at(re);
    return c ? columnLetter(c) : null;
  };
  const partial = one(MARK_PARTIAL);
  const fully = one(MARK_FULLY);
  const no = one(MARK_NO);
  if (!partial || !fully || !no) return null;
  const cost = at(MARK_COST);
  return { partial, fully, no, ...(cost ? { cost: columnLetter(cost), cost_label: words(header[cost - 1]) } : {}) };
}

const QUESTION_HEADER = /requirement|crit[ie]+r|question|capabilit|outcome|description|item/i;
// NJNG Appendix 1 heads its answer column "COMMENTS / EVIDENCE".
const ANSWER_HEADER = /substantiation|answer|response|vendor comment|proponent comment|explanation|^comments?\b|evidence/i;
const YES_NO_HEADER = /yes\s*\/\s*no|\(y\/n\)|fully meets|compliance|comply/i;
// PECO (D-461): "QUESTION NUMBER".
const ID_HEADER = /^(id|#|no\.?|ref|(item|question)(\s*(#|no\.?|number))?|number)$/i;
/**
 * A column that describes the answer is never where the answer goes: the buyer's choices (PECO:
 * "RESPONSE OPTIONS" beside "RESPONSE TO QUESTION") or the kind of answer it wants (Santander:
 * "Response Type" holding "Short Answer", beside "Vendor Response (Narrative/Table)").
 */
const OPTIONS_HEADER = /\boptions?\b|\bchoices?\b|^\s*(?:response|answer)\s+(?:type|format)\s*$/i;
/** A mark the buyer asks for beside the answer (UCLA: "Does Not Meet Qualification" / "Meets Qualification"; NJNG: "YES (PARTIAL)", "YES (FULLY)", "NO", "ADDITIONAL COST"): never the answer's cell. */
const MARK_HEADER = /\bmeets?\b|does not meet|qualif|^yes\b|^no$|partial|fully|additional cost/i;

/**
 * Per sheet: the header row, then the question, answer, yes/no and id columns.
 * Header keywords decide first (deterministic on filled or blank questionnaires,
 * e.g. Saskatchewan Appendix E: "Mandatory Requirements" / "Proponent Substantiation").
 * Fallback for unlabelled sheets: question = longest text column, answer = first
 * mostly-empty column to its right. Sheets with no plausible header (cover tabs) are skipped.
 * Only what Excel shows counts (D-461): a hidden row or column reads as empty, so it is never the question or the answer.
 * The `export` module uses `question_rows` + `answer_column` for fill-in-place.
 */
export async function questionnaireLayoutForFile(filePath: string): Promise<QuestionnaireLayout[]> {
  const { sheets } = await openWorkbook(filePath);
  return sheets.flatMap((sheet) => sheetLayout(sheet) ?? []);
}

export function sheetLayout(sheet: ExcelJS.Worksheet): QuestionnaireLayout | null {
  const maxCol = sheet.columnCount;
  if (maxCol < 2) return null;
  const text = (r: number, c: number) => shownText(sheet, r, c);
  const rowTexts = (r: number) => Array.from({ length: maxCol }, (_, i) => text(r, i + 1).trim());

  // Header row: first of the top 10 rows with >= 3 distinct non-empty cells and at least one question or answer keyword.
  let header_row = 0;
  for (let r = 1; r <= Math.min(10, sheet.rowCount); r++) {
    const t = rowTexts(r);
    const distinct = new Set(t.filter(Boolean));
    if (distinct.size >= 3 && t.some((x) => QUESTION_HEADER.test(x) || ANSWER_HEADER.test(x))) { header_row = r; break; }
  }
  const usingHeader = header_row > 0;
  if (!usingHeader) header_row = 1;
  const header = rowTexts(header_row);

  const totalLen = new Array<number>(maxCol + 1).fill(0);
  const filledCount = new Array<number>(maxCol + 1).fill(0);
  let dataRows = 0;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= header_row) return;
    let rowHasContent = false;
    for (let c = 1; c <= maxCol; c++) {
      const t = text(rowNumber, c);
      if (t.trim()) { totalLen[c] += t.length; filledCount[c] += 1; rowHasContent = true; }
    }
    if (rowHasContent) dataRows++;
  });
  if (dataRows < 2) return null;

  const findHeader = (re: RegExp, exclude: number[] = []) => {
    const i = header.findIndex((h, idx) => h && re.test(h) && !exclude.includes(idx + 1));
    return i >= 0 ? i + 1 : null;
  };
  const id_column = usingHeader ? findHeader(ID_HEADER) : null;
  // "Item No." is the item's number, not its words: the question column is another one.
  // NJNG: "Requirement" is a two-word label and "Detailed Requirement" holds the words. Of the question headers, the one with the most text is the question.
  let question_column: number | null = null;
  if (usingHeader) {
    const candidates = header.flatMap((h, idx) => (h && QUESTION_HEADER.test(h) && idx + 1 !== id_column ? [idx + 1] : []));
    const notAnswers = candidates.filter((c) => !ANSWER_HEADER.test(header[c - 1]) && !MARK_HEADER.test(header[c - 1]));
    const pool = notAnswers.length ? notAnswers : candidates;
    for (const c of pool) if (question_column === null || totalLen[c] > totalLen[question_column]) question_column = c;
  }
  if (!question_column) {
    // No header names the question (Panacea: "Category | Response"): the longest text column, but never one
    // whose header names the answer side. On a filled sheet TSI's answers are the longest text, and taking
    // them as the questions leaves no answer column at all. Mark and yes/no words are left out of this test:
    // "Minimum Qualifications" and "Statement of Compliance" head real question columns.
    const answerSide = (c: number) => usingHeader && [ANSWER_HEADER, OPTIONS_HEADER].some((re) => re.test(header[c - 1] ?? ""));
    const columns = Array.from({ length: maxCol }, (_, i) => i + 1);
    const pool = columns.some((c) => !answerSide(c)) ? columns.filter((c) => !answerSide(c)) : columns;
    let best = -1;
    question_column = pool[0];
    for (const c of pool) if (totalLen[c] > best) { best = totalLen[c]; question_column = c; }
  }
  const yes_no_column = usingHeader ? findHeader(YES_NO_HEADER, [question_column]) : null;
  // Prefer the explicit "substantiation" column; a "Proponent Response (Yes/No)" header also matches ANSWER_HEADER, so exclude it.
  const optionColumns = usingHeader ? header.flatMap((h, idx) => (h && OPTIONS_HEADER.test(h) ? [idx + 1] : [])) : [];
  let answer_column: number | null = usingHeader ? (findHeader(/substantiation/i) ?? findHeader(ANSWER_HEADER, [question_column, ...(yes_no_column ? [yes_no_column] : []), ...optionColumns])) : null;
  const answerHeaders = usingHeader
    ? header.flatMap((h, idx) => {
        const c = idx + 1;
        const out = c === question_column || c === yes_no_column || c === id_column || optionColumns.includes(c) || MARK_HEADER.test(h);
        return h && !out && ANSWER_HEADER.test(h) ? [c] : [];
      })
    : [];
  // A header-found column counts as "header" only when it is that one answer header (never a mark column the keyword pass let through).
  let answer_by: QuestionnaireLayout["answer_by"] = answer_column ? (answerHeaders.length === 1 && answerHeaders[0] === answer_column ? "header" : "header_ambiguous") : null;
  if (!answer_column) {
    for (let c = question_column + 1; c <= maxCol; c++) {
      if (usingHeader && (MARK_HEADER.test(header[c - 1] ?? "") || optionColumns.includes(c))) continue;
      if (dataRows > 0 && filledCount[c] / dataRows < 0.5) { answer_column = c; answer_by = "empty"; break; }
    }
  }
  // Keyword pass can land question and answer on the same column (e.g. a header typo). Re-pick the question column by text volume, excluding the answer-side columns.
  if (answer_column && question_column === answer_column) {
    const excluded = new Set([answer_column, yes_no_column, id_column].filter((c): c is number => c != null));
    let best = -1;
    for (let c = 1; c <= maxCol; c++) if (!excluded.has(c) && totalLen[c] > best) { best = totalLen[c]; question_column = c; }
  }
  if (!usingHeader) {
    // Unlabelled sheet: only accept it as a questionnaire when some column looks like an item id on most rows (cover tabs have none).
    let idLike: number | null = null;
    for (let c = 1; c <= maxCol && !idLike; c++) {
      let n = 0;
      sheet.eachRow((_row, r) => { if (r > header_row && /^[A-Za-z]?\d+(\.\d+)*[a-z]?$/.test(text(r, c).trim())) n++; });
      if (n >= Math.max(2, dataRows * 0.5)) idLike = c;
    }
    if (!idLike || !answer_column) return null;
  }

  const qColumn = question_column;
  const rowsWithWords: { rowNumber: number; q: string; id: string; a: string }[] = [];
  sheet.eachRow((_row, rowNumber) => {
    if (rowNumber <= header_row) return;
    const q = text(rowNumber, qColumn).trim();
    if (!q) return;
    const id = id_column ? text(rowNumber, id_column).trim() : "";
    const a = answer_column ? text(rowNumber, answer_column).trim() : "";
    rowsWithWords.push({ rowNumber, q, id, a });
  });
  // NJNG: when most rows carry an item number, a row without one continues the item above it (a list of statuses, a second sentence) and has no answer cell of its own.
  const numbered = rowsWithWords.filter((r) => r.id && r.id !== r.q).length;
  const itemsAreNumbered = id_column !== null && numbered >= rowsWithWords.length * 0.5;
  const question_rows: number[] = [];
  for (const { rowNumber, q, id, a } of rowsWithWords) {
    // Merged section headings repeat the same text across the question and answer (or id) columns.
    if ((a && a === q) || (id && id === q)) continue;
    if (itemsAreNumbered && !id) continue;
    question_rows.push(rowNumber);
  }

  return {
    sheet: sheet.name,
    header_row,
    header,
    id_column,
    question_column,
    question_column_letter: columnLetter(question_column),
    answer_column,
    answer_column_letter: answer_column ? columnLetter(answer_column) : null,
    answer_by,
    yes_no_column,
    question_rows,
    mark_columns: usingHeader ? markColumns(header) : null,
    row_count: dataRows,
  };
}

/** Contract-named entry point: looks up the package item's stored file. */
export async function questionnaireLayout(db: Db, package_item_id: string): Promise<QuestionnaireLayout[]> {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`questionnaireLayout: no package_item ${package_item_id}`);
  return questionnaireLayoutForFile(item.storage_reference);
}
