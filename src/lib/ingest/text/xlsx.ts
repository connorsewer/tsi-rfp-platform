import type ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items } from "@/lib/domain/schema";
import type { ExtractedChunk } from "./types";
import { columnLetter, openWorkbook, shownCells, shownText, workbookOf } from "./workbook";
import { sheetForm, type FormPair } from "./xlsx-form";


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
   * column letters. Only when the header has all three of partial, fully and no, or a Meets / Does Not Meet pair (D-562); cost only when it has one.
   * D-593: or one column whose dropdown list holds the marks ("Fully Compliant" / "Partially Compliant" / "Non-Compliant").
   */
  mark_columns: MarkColumns | null;
  /** D-563: the answer column's header in the buyer's words ("REFERENCE #1", "COMMENT"), or null when it has none. */
  answer_label: string | null;
  /**
   * D-563: the row's other cells to fill, each under its header in the buyer's words: the rest of a grid
   * ("REFERENCE #2", "REFERENCE #3") or a field beside the answer ("Fee Structure & Rate"). Empty on most sheets.
   * `held`: the question rows whose cell in that column already holds the buyer's words ("N/A", an instruction), which
   * get no field there.
   */
  field_columns: Array<{ column: number; letter: string; label: string; held: number[] }>;
  row_count: number;
}

/**
 * Column letters, plus the cost column's header in the buyer's own words, which Draft shows as its label.
 * A sheet with two marks (D-562: "Does Not Meet Qualification" / "Meets Qualification") has no partial column,
 * and `words` keeps each mark's header in the buyer's words, which Draft shows on its choices.
 */
export interface MarkColumns {
  partial?: string;
  fully: string;
  no: string;
  cost?: string;
  cost_label?: string;
  words?: { partial?: string; fully: string; no: string };
  /**
   * D-593: every mark is the same cell, which takes the chosen mark's word from the buyer's dropdown list, never an X.
   * `words` then holds each list word, in the list's order.
   */
  one_cell?: true;
}

/**
 * D-593: the words a dropdown list may use for each mark. "Non-Compliant" and "Not met" are tried as no before "Compliant" as fully.
 * A plain Yes and No list is never marks: it stays the short Yes or No column, written from the answer's first word.
 */
const LIST_NO = /\bnon[-\s]?complian|\bnot\s+(complian|met\b|meet)|^does\s+not\s+meet\b|^cannot\b/i;
const LIST_PARTIAL = /\bpartial(ly)?\b/i;
const LIST_FULLY = /\bfully\b|^complian(t|ce)$|^complies\b|^meets?\b/i;

/**
 * D-593: a dropdown list that is the marks, each word named once, in the list's order: a fully word and a no word, and
 * at most one partial word. Any other word in the list ("Not Applicable", "Monthly"), or two words for one mark, and it is not.
 */
export function listMarkWords(list: string[]): { partial?: string; fully: string; no: string } | null {
  const out: { partial?: string; fully?: string; no?: string } = {};
  for (const raw of list) {
    const w = raw.replace(/\s+/g, " ").trim();
    const mark = LIST_NO.test(w) ? "no" : LIST_PARTIAL.test(w) ? "partial" : LIST_FULLY.test(w) ? "fully" : null;
    if (!mark || out[mark] !== undefined) return null;
    out[mark] = w;
  }
  return out.fully && out.no ? (out as { partial?: string; fully: string; no: string }) : null;
}

/** A cell's dropdown list, or null. */
export type CellChoices = (row: number, col: number) => string[] | null;

/** One view per loaded workbook, for callers that pass no lists: each sheet of a file reuses it. */
const views = new WeakMap<ExcelJS.Workbook, ReturnType<typeof workbookOf>>();
function loadedLists(book: ExcelJS.Workbook): ReturnType<typeof workbookOf> {
  let v = views.get(book);
  if (!v) views.set(book, (v = workbookOf(book)));
  return v;
}

const MARK_PARTIAL = /^yes\b.*\bpartial(ly)?\b/i;
const MARK_FULLY = /^yes\b.*\bfully\b/i;
// "NO" exactly: "No." heads an item number column (ID_HEADER), never a mark.
const MARK_NO = /^no$/i;
const MARK_COST = /^additional\s+costs?\b/i;
// D-562: "Meets Requirement" / "Does Not Meet Requirement", "Meets Qualification" / "Does Not Meet Qualification".
const MARK_MEETS = /^meets\b/i;
const MARK_DOES_NOT_MEET = /^does\s+not\s+meet\b/i;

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
  const cost = at(MARK_COST);
  const costPart = cost ? { cost: columnLetter(cost), cost_label: words(header[cost - 1]) } : {};
  const partial = one(MARK_PARTIAL);
  const fully = one(MARK_FULLY);
  const no = one(MARK_NO);
  if (partial && fully && no) return { partial, fully, no, ...costPart };
  // Two marks: Meets is "fully", Does Not Meet is "no", each shown in the buyer's words.
  const meets = at(MARK_MEETS);
  const doesNot = at(MARK_DOES_NOT_MEET);
  if (!meets || !doesNot) return null;
  return { fully: columnLetter(meets), no: columnLetter(doesNot), ...costPart, words: { fully: words(header[meets - 1]), no: words(header[doesNot - 1]) } };
}

/**
 * D-593: the one headed column whose dropdown list, on at least half the question rows, is the marks (`listMarkWords`).
 * Two such columns are not a mark: Signet cannot tell which one the buyer scores.
 */
function listMarkColumn(header: string[], rows: number[], skip: Array<number | null>, choices: CellChoices): MarkColumns | null {
  if (!rows.length) return null;
  const found: MarkColumns[] = [];
  for (let c = 1; c <= header.length; c++) {
    if (!header[c - 1] || skip.includes(c)) continue;
    const lists = rows.map((r) => choices(r, c)?.join("\u0000") ?? null);
    const first = lists.find((l): l is string => l !== null);
    if (first === undefined || lists.filter((l) => l === first).length * 2 < rows.length) continue;
    const words = listMarkWords(first.split("\u0000"));
    if (!words) continue;
    const letter = columnLetter(c);
    found.push({ fully: letter, ...(words.partial ? { partial: letter } : {}), no: letter, one_cell: true, words });
  }
  return found.length === 1 ? found[0] : null;
}

// D-563: "INFORMATION REQUESTED" heads the labels of a references grid.
const QUESTION_HEADER = /requirement|crit[ie]+r|question|capabilit|outcome|description|item|requested/i;
/**
 * D-563: a column the buyer keeps for itself is never a cell TSI fills: its scoring, its notes, its own
 * clarifications, and a header that is only a date ("Date", "Date Requested").
 */
const BUYER_USE = /score|points|weight|evaluat|reviewer|for\s.*\buse\b|office use|internal use|buyer|purchaser|agency|owner|clarification/i;
const DATE_ONLY = /^date(\s+(requested|received|issued|asked|answered|submitted))?$/i;
// NJNG Appendix 1 heads its answer column "COMMENTS / EVIDENCE".
const ANSWER_HEADER = /substantiation|answer|response|vendor comment|proponent comment|explanation|^comments?\b|evidence/i;
const YES_NO_HEADER = /yes\s*\/\s*no|\(y\/n\)|fully meets|compliance|comply/i;
// PECO (D-461): "QUESTION NUMBER".
const ID_HEADER = /^(id|#|no\.?|ref|item(\s*(#|no\.?|number))?|question\s*(#|no\.?|number)|number)$/i;
/** A column that lists the buyer's choices ("RESPONSE OPTIONS" beside "RESPONSE TO QUESTION") describes the answer; it is never where the answer goes. */
const OPTIONS_HEADER = /\boptions?\b|\bchoices?\b/i;
/** The kind of answer the buyer wants, as the whole header ("Response Type" beside "Vendor Response"). It describes the answer too, unless it is the only place for one. */
const KIND_HEADER = /^\s*(?:response|answer)\s+(?:type|format)\s*$/i;
/** A cell that only numbers its row: "A", "1.2", "IV.", "Section 3". */
const ROW_NUMBER = /^(?:section|part|item|tab)?\s*(?:[ivxlc]+|[a-z]?[\d.]*)[.)]?$/i;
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
  const wb = await openWorkbook(filePath);
  return wb.sheets.flatMap((sheet) => sheetLayout(sheet, (r, c) => wb.choices(sheet, r, c)) ?? []);
}

/**
 * `choices` gives a cell's dropdown list. The file's own reader passes the workbook's, which also reads the lists Excel
 * keeps in a sheet's extension; without it, only the lists ExcelJS loads count.
 */
export function sheetLayout(sheet: ExcelJS.Worksheet, choices?: CellChoices): QuestionnaireLayout | null {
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
  const wordCount = new Array<number>(maxCol + 1).fill(0);
  let dataRows = 0;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= header_row) return;
    let rowHasContent = false;
    for (let c = 1; c <= maxCol; c++) {
      const t = text(rowNumber, c);
      if (t.trim()) { totalLen[c] += t.length; filledCount[c] += 1; rowHasContent = true; if (!ROW_NUMBER.test(t.trim())) wordCount[c] += 1; }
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
    // D-561: the question header can name a section ("A - Setup") or be empty, so the only question words left on
    // the header may be a mark column's ("Meets Requirement"). The mark is never the question:
    // the question is then the column with the most words that no header names as an id, answer, mark or choice.
    // Only when no such column holds words, just section letters or numbers, may a mark or yes/no word head the questions
    // ("Minimum Qualifications", "Statement of Compliance").
    const named = (c: number, ...res: RegExp[]) => res.some((re) => re.test(header[c - 1]));
    const unnamed = Array.from({ length: maxCol }, (_, i) => i + 1).filter((c) => c !== id_column && totalLen[c] > 0 && !named(c, ANSWER_HEADER, OPTIONS_HEADER));
    const unmarked = unnamed.filter((c) => !named(c, MARK_HEADER, YES_NO_HEADER));
    const byWords = unmarked.some((c) => wordCount[c] * 2 >= filledCount[c]) ? unmarked : unnamed;
    const pool = notAnswers.length ? notAnswers : byWords.length ? byWords : candidates;
    for (const c of pool) if (question_column === null || totalLen[c] > totalLen[question_column]) question_column = c;
  }
  if (!question_column) {
    let best = -1;
    question_column = 1;
    for (let c = 1; c <= maxCol; c++) if (totalLen[c] > best) { best = totalLen[c]; question_column = c; }
  }
  const yes_no_column = usingHeader ? findHeader(YES_NO_HEADER, [question_column]) : null;
  // Prefer the explicit "substantiation" column; a "Proponent Response (Yes/No)" header also matches ANSWER_HEADER, so exclude it.
  const answerNamed = header.some((h, idx) => idx + 1 !== question_column && idx + 1 !== yes_no_column && ANSWER_HEADER.test(h) && !KIND_HEADER.test(h) && !OPTIONS_HEADER.test(h));
  const describesAnswer = (h: string, c: number) => OPTIONS_HEADER.test(h) || (KIND_HEADER.test(h) && (answerNamed || filledCount[c] * 2 >= dataRows));
  const optionColumns = usingHeader ? header.flatMap((h, idx) => (h && describesAnswer(h, idx + 1) ? [idx + 1] : [])) : [];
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
  // D-561: a second section may repeat the header row inside the sheet ("Item No." | "B - Reports" |
  // "Does Not Meet Requirement" | "Meets Requirement"). It is a heading, never a question with an answer cell.
  // Answer and yes/no cells are left out of the count: a template may print "Response" or "Yes/No" in them as a placeholder.
  const idHeader = id_column ? header[id_column - 1] : "";
  const repeatsHeader = (r: number, id: string) =>
    (id !== "" && id === idHeader) ||
    header.filter((h, idx) => h && idx + 1 !== answer_column && idx + 1 !== yes_no_column && text(r, idx + 1).trim() === h).length >= 2;
  const question_rows: number[] = [];
  for (const { rowNumber, q, id, a } of rowsWithWords) {
    // Merged section headings repeat the same text across the question and answer (or id) columns.
    if ((a && a === q) || (id && id === q)) continue;
    if (repeatsHeader(rowNumber, id)) continue;
    if (itemsAreNumbered && !id) continue;
    question_rows.push(rowNumber);
  }

  // D-563: the row's other cells to fill. A headed column that is not the question, id, answer, yes/no, choice or mark
  // column, and is empty on most question rows: the rest of a grid ("REFERENCE #2") or a field ("Fee Structure & Rate").
  const listOf: CellChoices = choices ?? ((r, c) => loadedLists(sheet.workbook).choices(sheet, r, c));
  const marks = usingHeader ? (markColumns(header) ?? listMarkColumn(header, question_rows, [question_column, answer_column, id_column, ...optionColumns], listOf)) : null;
  // D-593: a list-mark column is the mark, never a Yes or No cell for the answer's first word.
  const yes_no = marks?.one_cell && columnLetter(yes_no_column ?? 0) === marks.fully ? null : yes_no_column;
  const markLetters = new Set(marks ? [marks.partial, marks.fully, marks.no, marks.cost].filter(Boolean) : []);
  const field_columns: QuestionnaireLayout["field_columns"] = [];
  if (usingHeader && answer_column && question_rows.length) {
    for (let c = 1; c <= maxCol; c++) {
      const h = header[c - 1];
      if (!h || c === question_column || c === answer_column || c === id_column || c === yes_no || optionColumns.includes(c)) continue;
      if (MARK_HEADER.test(h) || markLetters.has(columnLetter(c)) || BUYER_USE.test(h) || DATE_ONLY.test(h.trim())) continue;
      const held = question_rows.filter((r) => text(r, c).trim());
      if (held.length / question_rows.length < 0.5) field_columns.push({ column: c, letter: columnLetter(c), label: h, held });
    }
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
    yes_no_column: yes_no,
    question_rows,
    mark_columns: marks,
    answer_label: usingHeader && answer_column ? header[answer_column - 1] || null : null,
    field_columns,
    row_count: dataRows,
  };
}

/** D-592: every sheet's questionnaire layout and form pairs, from one open of the file. */
export async function sheetReadingForFile(filePath: string): Promise<{ layouts: QuestionnaireLayout[]; forms: Array<{ sheet: string } & FormPair> }> {
  const { sheets } = await openWorkbook(filePath);
  return {
    layouts: sheets.flatMap((sheet) => sheetLayout(sheet) ?? []),
    forms: sheets.flatMap((sheet) => sheetForm(sheet).map((p) => ({ sheet: sheet.name, ...p }))),
  };
}

/** Contract-named entry point: looks up the package item's stored file. */
export async function questionnaireLayout(db: Db, package_item_id: string): Promise<QuestionnaireLayout[]> {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`questionnaireLayout: no package_item ${package_item_id}`);
  return questionnaireLayoutForFile(item.storage_reference);
}

/** D-592: the same for a package item's stored file. */
export async function sheetReading(db: Db, package_item_id: string) {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`sheetReading: no package_item ${package_item_id}`);
  return sheetReadingForFile(item.storage_reference);
}
