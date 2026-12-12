import { readFileSync } from "node:fs";
import path from "node:path";
import { pdfReader } from "@/lib/ingest/passages/pdf";
import type ExcelJS from "exceljs";
import { count } from "@/lib/format/count";
import { columnShown, openWorkbook, shownText } from "@/lib/ingest/text/workbook";
import { sheetLayout } from "@/lib/ingest/text/xlsx";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { docxSavedOn, readProposalDoc, savedDay, type ProposalPiece } from "./proposals";

/**
 * D-533. The file types a submitted proposal can come in, in one place: each reader cuts its file
 * into the pieces D-254's gate takes, so pricing, the checksum, the match and approval stay one path
 * whatever the type. No model calls.
 */

export type ProposalFormatKind = "word" | "workbook" | "pdf";

export interface ProposalSplit {
  pieces: ProposalPiece[];
  /** What the reader left out on purpose, in plain words ("page headers and footers"). */
  left_out: string[];
}

export interface ProposalFormat {
  kind: ProposalFormatKind;
  /** The extension the kept file is stored under. */
  ext: string;
  split(filePath: string): Promise<ProposalSplit>;
  /** When the file was last saved, from its own properties (YYYY-MM-DD), or null. */
  savedOn(filePath: string): string | null;
  /** Why nothing came out of a file that opened. */
  none: string;
  /** A file of this type that would not open. */
  unreadable: string;
}

/** Word's own split (D-254): the template's question styles, else its section headings. */
const word: ProposalFormat = {
  kind: "word",
  ext: ".docx",
  split: async (filePath) => ({ pieces: await readProposalDoc(filePath), left_out: [] }),
  savedOn: docxSavedOn,
  none: "No answers were found in that file. It needs the TSI template's question styles or section headings.",
  unreadable: "That file could not be read as a Word document.",
};

/**
 * A filled questionnaire: on each sheet Excel shows, the question column and the answer column the
 * layout finder names. Only an answer column found by its header counts: the finder's other way (the
 * first mostly empty column) fits a blank questionnaire and would take the buyer's words on a filled one.
 * And only when no other column's header could name the answer too: a buyer's "Required Evidence" or
 * "Expected Response" beside TSI's column would put the buyer's words in From RFPs, so such a sheet
 * gives nothing and the result names it.
 */
export async function splitWorkbook(filePath: string): Promise<ProposalSplit> {
  const wb = await openWorkbook(filePath, "This workbook");
  const { sheets, left_out } = wb;
  const pieces: ProposalPiece[] = [];
  const used = new Set<string>();
  const unsure: string[] = [];
  let ordinal = 0;
  for (const sheet of sheets) {
    const layout = sheetLayout(sheet, (r, c) => wb.choices(sheet, r, c));
    if (layout?.answer_by === "header_ambiguous") unsure.push(sheet.name);
    if (!layout || layout.answer_by !== "header" || !layout.answer_column) continue;
    const { answer_column, question_column, id_column } = layout;
    // The finder also takes "Compliance" or "Comply" as a yes/no column, which on a filled sheet is often the buyer's reference; only a header that asks for a yes or no is TSI's.
    const yes_no_column = layout.yes_no_column && TSI_YES_NO.test(layout.header[layout.yes_no_column - 1] ?? "") ? layout.yes_no_column : null;
    for (const row of layout.question_rows) {
      const answer = [yes_no_column ? answerText(sheet, row, yes_no_column) : "", answerText(sheet, row, answer_column)]
        .map((s) => s.trim())
        .filter(Boolean)
        .join("\n");
      if (!answer) continue;
      const q = answerText(sheet, row, question_column).trim();
      if (!q) continue;
      const id = id_column ? answerText(sheet, row, id_column).trim() : "";
      pieces.push({ kind: "question", question: id && !q.startsWith(id) ? `${id} ${q}` : q, section: sheet.name, answer, ordinal: ++ordinal });
      used.add(sheet.name);
    }
  }
  const out: string[] = [];
  if (unsure.length) out.push(`${unsure.length === 1 ? "the sheet" : "the sheets"} ${unsure.join(", ")}, where more than one column could hold the answer`);
  const unused = sheets.filter((s) => !used.has(s.name) && !unsure.includes(s.name)).map((s) => s.name);
  if (unused.length) out.push(`${unused.length === 1 ? "the sheet" : "the sheets"} ${unused.join(", ")}, with no answers`);
  // What Excel hides is never read (D-461); say so, as the page text's note does.
  if (left_out.sheets.length) out.push(count(left_out.sheets.length, "hidden sheet"));
  if (left_out.columns) out.push(count(left_out.columns, "hidden column"));
  if (left_out.rows) out.push(count(left_out.rows, "hidden row"));
  return { pieces, left_out: out };
}

const TSI_YES_NO = /yes\s*\/\s*no|\(y\/n\)|fully meets/i;

/**
 * A cell's words as the sheet shows them, for a proposal. A formula is never the words: its saved
 * result is, when it has one (ExcelJS never works a formula out). An error ("#REF!") is no words.
 * What Excel hides reads as empty.
 */
function answerText(sheet: ExcelJS.Worksheet, row: number, col: number): string {
  const r = sheet.getRow(row);
  if (r.hidden || !columnShown(sheet, col)) return "";
  const cell = r.getCell(col);
  const errorOf = (v: unknown) => typeof v === "object" && v !== null && "error" in v;
  if (cell.formula) {
    const r: unknown = cell.result;
    if (r == null || errorOf(r) || r instanceof Date) return "";
    return typeof r === "object" ? "" : String(r);
  }
  if (errorOf(cell.value)) return "";
  return shownText(sheet, row, col);
}

const workbook: ProposalFormat = {
  kind: "workbook",
  ext: ".xlsx",
  split: splitWorkbook,
  savedOn: docxSavedOn,
  none: "No answers were found in that workbook. Each sheet needs a header row with a question column and an answer column, such as Question and Response.",
  unreadable: "That file could not be read as an Excel workbook.",
};

/**
 * A PDF has lost Word's styles, so it is split by its headings (a short line set all in bold): each
 * heading and the text under it to the next one. Page furniture (running headers and footers, page
 * numbers, a repeated legend) never enters an answer, and text before the first heading (a cover,
 * contents) is no piece. Scanned pages are not read here, so a scan gives nothing.
 */
export async function splitPdf(filePath: string): Promise<ProposalSplit> {
  // No engine on this path (D-254), whatever SCAN_READ says.
  const read = await pdfReader({ scans: false, ocr: false }).read(filePath);
  const pieces: ProposalPiece[] = [];
  let open: { question: string; section: string; parts: string[] } | null = null;
  // The headings above this one, larger first: a PDF keeps no heading levels, so the type size stands
  // for one. A piece's section is the nearest larger heading, so a "Contingency Rates" under "Pricing"
  // is left out by the pricing rule as Word's is.
  const above: Array<{ text: string; size: number }> = [];
  const flush = () => {
    const answer = open?.parts.join("\n").trim();
    if (open && answer) pieces.push({ kind: "section", question: open.question, section: open.section, answer, ordinal: pieces.length + 1 });
    open = null;
  };
  let furniture = false;
  for (const p of read.passages) {
    if (p.shape === "furniture") {
      furniture = true;
      continue;
    }
    if (p.shape === "heading") {
      flush();
      const size = p.style.size ?? 0;
      while (above.length && above[above.length - 1].size <= size) above.pop();
      const text = p.text.trim();
      open = { question: text, section: above.map((h) => h.text).join(" / "), parts: [] };
      above.push({ text, size });
      continue;
    }
    if (open) open.parts.push(p.shape === "table_row" ? p.text.replace(/\t+/g, " | ") : p.text);
  }
  flush();
  const out = furniture ? ["page headers and footers"] : [];
  if (read.pages_without_text) out.push(`${count(read.pages_without_text, "scanned page")} with no text to read`);
  if (read.capped && read.pages_read != null && read.page_count != null) out.push(`pages ${read.pages_read + 1} to ${read.page_count}, past what Signet reads`);
  return { pieces, left_out: out };
}

/**
 * The PDF's own modification date, from its info dictionary or its XMP packet. Read off the bytes, so
 * an untrusted file is never parsed in the app's process (the passage reader parses it in a worker).
 * The latest one wins: an incremental save appends the newer date, and an embedded picture's older
 * date never stands for the file's. A day that is not on the calendar ("2026-02-31") is no day.
 */
export function pdfSavedOn(filePath: string, today: string = dayInZone(new Date(), teamZone())): string | null {
  const text = readFileSync(filePath).toString("latin1");
  const stamps = [...text.matchAll(/\/ModDate\s*\(D:(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?(Z|[+-]\d{2}'?\d{2}'?)?|<xmp:ModifyDate>([^<]+)</g)].map((m) => {
    if (m[8]) return m[8];
    const time = m[4] ? `T${m[4]}:${m[5]}:${m[6] ?? "00"}` : "";
    const zone = m[4] && m[7] && m[7] !== "Z" ? m[7].replace(/'/g, "") : m[4] ? "Z" : "";
    return `${m[1]}-${m[2]}-${m[3]}${time}${zone}`;
  });
  // A day after today is a wrong clock, never the day it was sent.
  const real = stamps.map((s) => savedDay(s)).filter((d): d is string => d !== null && d <= today);
  return real.sort().at(-1) ?? null;
}

const pdf: ProposalFormat = {
  kind: "pdf",
  ext: ".pdf",
  split: splitPdf,
  savedOn: (filePath) => pdfSavedOn(filePath),
  none: "No answers were found in that PDF. If it is a scan, add the Word or Excel file instead.",
  unreadable: "That file could not be read as a PDF.",
};

/** Keyed by `PROPOSAL_TYPES` (`library/upload-types.ts`), the client-safe list the picker offers; a test holds the two together. */
export const FORMATS: Record<string, ProposalFormat> = { ".docx": word, ".xlsx": workbook, ".pdf": pdf };

/** The reader for a file, by its extension, or null when a submitted proposal can't come in that type. */
export function proposalFormatOf(fileName: string): ProposalFormat | null {
  return FORMATS[path.extname(fileName).toLowerCase()] ?? null;
}
