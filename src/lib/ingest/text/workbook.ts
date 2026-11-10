import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { checkZip, XLSX_LIMITS } from "../zip-guard";
import { readZipEntryText } from "./docx";

/**
 * A workbook as the bidder sees it in Excel (D-461): the visible sheets, and on them only the rows
 * and columns Excel shows, with each answer cell's dropdown choices. Every Excel reader goes
 * through here (page text, passages, the questionnaire layout export fills), so they agree on what
 * the file says. What Excel hides (a buyer system's ids, its dropdown list sheets, a hidden copy
 * of a sheet) is left out and counted, never read as the buyer's words.
 */
export interface Workbook {
  book: ExcelJS.Workbook;
  /** The sheets Excel shows, in workbook order. */
  sheets: ExcelJS.Worksheet[];
  /** What the reader left out because Excel hides it. */
  left_out: LeftOut;
  /** The dropdown choices of a cell on a visible sheet, or null when it has no list. */
  choices(sheet: ExcelJS.Worksheet, row: number, col: number): string[] | null;
}

export interface LeftOut {
  /** Hidden sheets with any words on them. */
  sheets: string[];
  /** Hidden columns and rows on visible sheets that hold words. */
  columns: number;
  rows: number;
}

export interface ShownCell {
  col: number;
  cell: ExcelJS.Cell;
  text: string;
}

/** Opens the file once: size-guarded like every zip, then loaded by ExcelJS, never evaluating formulas. */
export async function openWorkbook(filePath: string, label = "This spreadsheet"): Promise<Workbook> {
  const buf = readFileSync(filePath);
  checkZip(buf, XLSX_LIMITS, label);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buf as unknown as ExcelJS.Buffer);
  return workbookOf(book, extensionLists(buf));
}

/** The view over a workbook already loaded (tests, and callers that build one in memory). */
export function workbookOf(book: ExcelJS.Workbook, x14: Map<string, ListRule[]> = new Map()): Workbook {
  const sheets: ExcelJS.Worksheet[] = [];
  const left_out: LeftOut = { sheets: [], columns: 0, rows: 0 };
  book.eachSheet((sheet) => {
    if (sheet.state !== "visible") {
      if (sheet.actualRowCount > 0) left_out.sheets.push(sheet.name);
      return;
    }
    sheets.push(sheet);
    const hiddenCols = new Set<number>();
    sheet.eachRow((row) => {
      if (row.hidden) {
        if (row.hasValues) left_out.rows++;
        return;
      }
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        if (!columnShown(sheet, col) && cellText(cell).trim()) hiddenCols.add(col);
      });
    });
    left_out.columns += hiddenCols.size;
  });
  // A rule over a whole column names one list: read it once per sheet and formula, not once per row.
  const lists = new Map<string, string[] | null>();
  const listOf = (sheet: ExcelJS.Worksheet, formula: string) => {
    const key = `${sheet.name}\u0000${formula}`;
    if (!lists.has(key)) lists.set(key, listChoices(book, sheet, formula));
    return lists.get(key)!;
  };
  return {
    book,
    sheets,
    left_out,
    choices: (sheet, row, col) => {
      const cell = sheet.getRow(row).getCell(col);
      if (cell.isMerged && cell.master !== cell) return null;
      const typed = cell.dataValidation;
      const formula =
        typed?.type === "list" ? String(typed.formulae?.[0] ?? "") : (x14.get(sheet.name)?.find((r) => inRanges(r.sqref, row, col))?.formula ?? "");
      return formula ? listOf(sheet, formula) : null;
    },
  };
}

export function columnShown(sheet: ExcelJS.Worksheet, col: number): boolean {
  return !sheet.getColumn(col).hidden;
}

/** The row's cells that hold words and that Excel shows, in column order. A merged range's words are in its first cell only. */
export function shownCells(sheet: ExcelJS.Worksheet, row: ExcelJS.Row): ShownCell[] {
  if (row.hidden) return [];
  const out: ShownCell[] = [];
  row.eachCell({ includeEmpty: false }, (cell, col) => {
    if (!columnShown(sheet, col)) return;
    if (cell.isMerged && cell.master !== cell) return;
    const text = cellText(cell);
    if (text.trim()) out.push({ col, cell, text });
  });
  return out;
}

/** A cell's words if Excel shows it, else "". */
export function shownText(sheet: ExcelJS.Worksheet, row: number, col: number): string {
  const r = sheet.getRow(row);
  return r.hidden || !columnShown(sheet, col) ? "" : cellText(r.getCell(col));
}

/** The left-out note a read keeps, in plain words; null when nothing was hidden. */
export function leftOutNote(l: LeftOut): string | null {
  const parts = [
    l.sheets.length ? `${l.sheets.length} hidden ${l.sheets.length === 1 ? "sheet" : "sheets"} (${l.sheets.join(", ")})` : null,
    l.columns ? `${l.columns} hidden ${l.columns === 1 ? "column" : "columns"}` : null,
    l.rows ? `${l.rows} hidden ${l.rows === 1 ? "row" : "rows"}` : null,
  ].filter(Boolean);
  return parts.length ? `Excel hides ${parts.join(", ")} from the bidder, so Signet did not read them.` : null;
}

/** A list rule Excel 2010 and later write in the sheet's extension, which ExcelJS does not load: the cells it covers and the list it names. */
export interface ListRule {
  sqref: string;
  formula: string;
}

const MAX_CHOICES = 500;

/** The choices a list rule names: typed in the rule ("Yes,No"), a range on any sheet, or a defined name for one. Anything else (INDIRECT, OFFSET) gives null. */
function listChoices(book: ExcelJS.Workbook, sheet: ExcelJS.Worksheet, formula: string, depth = 0): string[] | null {
  const f = formula.trim().replace(/^=/, "");
  const typed = /^"([\s\S]*)"$/.exec(f);
  if (typed) return nonEmpty(typed[1].replace(/""/g, '"').split(","));
  const ref = /^(?:(?:'((?:[^']|'')+)'|([^'!]+))!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)$/i.exec(f);
  if (ref) {
    const name = ref[1]?.replace(/''/g, "'") ?? ref[2];
    const target = name ? book.getWorksheet(name) : sheet;
    if (!target) return null;
    const { top, left, bottom, right } = decodeRange(ref[3]);
    const out: string[] = [];
    for (let r = top; r <= bottom && out.length < MAX_CHOICES; r++) for (let c = left; c <= right && out.length < MAX_CHOICES; c++) out.push(cellText(target.getRow(r).getCell(c)));
    return nonEmpty(out);
  }
  if (depth === 0 && /^[A-Za-z_][\w.]*$/.test(f)) {
    const ranges = book.definedNames.getRanges(f)?.ranges ?? [];
    return ranges.length === 1 ? listChoices(book, sheet, ranges[0], 1) : null;
  }
  return null;
}

const nonEmpty = (xs: string[]) => {
  const out = xs.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  return out.length ? out : null;
};

function decodeRange(a1: string): { top: number; left: number; bottom: number; right: number } {
  const [from, to = from] = a1.replace(/\$/g, "").toUpperCase().split(":");
  const at = (x: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(x)!;
    return { col: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0), row: Number(m[2]) };
  };
  const a = at(from);
  const b = at(to);
  return { top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) };
}

function inRanges(sqref: string, row: number, col: number): boolean {
  return sqref.split(/\s+/).filter(Boolean).some((r) => {
    if (!/^\$?[A-Z]{1,3}\$?\d+(:\$?[A-Z]{1,3}\$?\d+)?$/i.test(r)) return false;
    const b = decodeRange(r);
    return row >= b.top && row <= b.bottom && col >= b.left && col <= b.right;
  });
}

const unescapeXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Each sheet's list rules from its `x14:dataValidations` extension, by sheet name. */
export function extensionLists(buf: Buffer): Map<string, ListRule[]> {
  const out = new Map<string, ListRule[]>();
  const workbookXml = readZipEntryText(buf, "xl/workbook.xml");
  const relsXml = readZipEntryText(buf, "xl/_rels/workbook.xml.rels");
  if (!workbookXml || !relsXml) return out;
  const targets = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[0])?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  for (const m of workbookXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]+)"/.exec(m[0])?.[1];
    const rid = /\br:id="([^"]+)"/.exec(m[0])?.[1];
    const part = rid ? targets.get(rid) : undefined;
    if (!name || !part) continue;
    const xml = readZipEntryText(buf, part);
    if (!xml || !xml.includes("x14:dataValidation")) continue;
    const rules: ListRule[] = [];
    for (const v of xml.matchAll(/<x14:dataValidation\b([^>]*)>([\s\S]*?)<\/x14:dataValidation>/g)) {
      if (!/\btype="list"/.test(v[1])) continue;
      const formula = /<x14:formula1>\s*<xm:f>([\s\S]*?)<\/xm:f>/.exec(v[2])?.[1];
      const sqref = /<xm:sqref>([\s\S]*?)<\/xm:sqref>/.exec(v[2])?.[1];
      if (formula && sqref) rules.push({ formula: unescapeXml(formula), sqref });
    }
    if (rules.length) out.set(unescapeXml(name), rules);
  }
  return out;
}

export function columnLetter(n: number): string {
  let s = "";
  let x = n;
  while (x > 0) {
    const rem = (x - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

/** Text form of a cell. Formula cells: the formula text, never the evaluated result. */
export function cellText(cell: ExcelJS.Cell): string {
  if (cell.formula) return cell.formula.startsWith("=") ? cell.formula : `=${cell.formula}`;
  const v = cell.value;
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((r) => r.text).join("");
    if ("text" in v) return String(v.text); // hyperlink display text
    if ("error" in v) return String(v.error);
    return String(cell.text ?? "");
  }
  // "1.10" typed into a cell formatted 0.00 is the number 1.1; read it as the sheet shows it.
  const places = typeof v === "number" ? /^0\.(0+)$/.exec(cell.numFmt ?? "")?.[1].length : undefined;
  if (typeof v === "number" && places) return v.toFixed(places);
  return String(v);
}
