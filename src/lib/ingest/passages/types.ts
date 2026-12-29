import type { PASSAGE_SHAPE } from "@/lib/domain/enums";
import type { TablePlace } from "./tables";

/**
 * The app owns the words. A passage is one piece of a file's
 * text, cut by code, never by a model: a heading, a list item, a paragraph, a table row or page
 * furniture. Every character a reader takes from a file belongs to exactly one passage, so a
 * later step can account for each one and nothing can fall between steps.
 */
export type PassageShape = (typeof PASSAGE_SHAPE)[number];

/** Where a passage sits in its file. A PDF passage can span pages (a sentence carried over a page break). */
export type PassageSpan =
  /** `runs`: inclusive [from, to] ranges of pdf.js text-content item indexes on that page; `box`: [x0, y0, x1, y1] in PDF user space (origin bottom left). */
  | { page: number; runs: [number, number][]; box: [number, number, number, number] }
  /** Word: `block` counts the body's paragraphs, lists and tables from 1; `item` a list item or table row within it, from 1. */
  | { block: number; item?: number }
  /** A workbook row, and the columns (from 1) that had text. */
  | { sheet: string; row: number; cols: number[] }
  /** A text file: `line` from 1. */
  | { line: number };

export interface PassageStyle {
  /** The font of most of the passage's characters, subset prefix removed ("Liberation-Sans-Bold"). */
  font?: string;
  size?: number;
  /** Every character is bold. */
  bold?: boolean;
  /** A bold run-in title at the start ("EXECUTION OF PROPOSAL:"), when the rest isn't bold. */
  lead?: string;
  /**
   * A short title alone on the passage's first line, the rest below it ("Legal Collections and Post-Judgment Services"),
   * when it is not bold. PDF only. The read takes it as it takes `lead` (`runInTitle`).
   */
  title_line?: string;
  /** Heading level, when the file says it (Word's Heading 1 to 6). */
  level?: number;
  /** Word list position: an auto-numbered item's printed number isn't in the text, so it's never taken as a label. */
  list?: { ordered: boolean; level: number; index: number };
  /** The passage's list marker was a bullet. */
  bullet?: boolean;
  /** A workbook row's dropdowns (D-461): the buyer's choices for each cell with a list, in column order. */
  choices?: PassageChoices[];
  /** D-651: which table the passage is in and where, when the file draws or marks one (`tables.ts`). */
  table?: TablePlace;
  /** The words came from a scanned page, so no one has seen them match the buyer's page yet. */
  ocr?: PassageOcr;
}

/** One dropdown on a workbook row: its column letter and the choices the buyer's list gives, as typed. */
export interface PassageChoices {
  column: string;
  options: string[];
}

/** How a passage's words were read off a scanned page. */
export interface PassageOcr {
  /** "picture": read off the page's picture. "layer": the scan's own hidden text layer, kept as the words. */
  source: "picture" | "layer";
  /** Mean sureness of the words, 0 to 100; null for a hidden layer (it says nothing about itself). */
  confidence: number | null;
  /** Words the engine was under 70% sure of, in reading order (capped). */
  doubtful: Array<{ word: string; conf: number }>;
  /** Tokens holding a digit, $ or %: a wrong number is the costliest misread, so a person checks every one. */
  digit_tokens: number;
}

export interface Passage {
  shape: PassageShape;
  /** The file's words, as the reader found them; whitespace between runs and lines collapsed to one space (a tab between table cells). */
  text: string;
  /** The buyer's own number read off the page ("1", "1.1.1", "A", "b", "Q12", "Section 7.1"), or null when the file prints none. */
  label: string | null;
  /** Where the words after the label start in `text` (0 when there is no marker). */
  body_start: number;
  /** First page, for a PDF; null for other files. */
  page: number | null;
  /** Last page, when a passage runs over a page break. */
  page_end: number | null;
  /** What a person reads as the place: "page 4", "paragraph 12", "Sheet1 row 5". */
  locator: string;
  anchor: PassageSpan[];
  style: PassageStyle;
  /** Non-whitespace characters the passage holds; what the coverage count adds up. */
  chars: number;
}

/** What a reader took from one file. */
export interface PassageRead {
  reader: string;
  passages: Passage[];
  /** Non-whitespace characters the reader took from the file, counted from its own atoms before any grouping. */
  source_chars: number;
  page_count: number | null;
  pages_read: number | null;
  /** Pages with no text layer (scans): read, but nothing on them to cut. */
  pages_without_text: number;
  /** The file was larger than a reader takes; the rest wasn't read. */
  capped: boolean;
  /** Which pages are scans and how each was read; absent when the reader doesn't look. */
  scans?: ScanReport;
  /** What the reader left out on purpose and why, in plain words (a workbook's hidden sheets, D-461); kept as the read's note. */
  left_out?: string | null;
}

/** Why a scanned page gave no words. "blank": the engine found nothing on it. "unreadable": too faint or blurred. */
export type ScanNotRead = "blank" | "unreadable" | "timeout" | "memory" | "page_limit" | "error";

/** What a read found out about a PDF's scanned pages. Pages count from 1. */
export interface ScanReport {
  /** Read off the page's picture. */
  picture: number[];
  /** The scan's own hidden text layer was kept as the words. */
  layer: number[];
  /** Scans the reader saw and hasn't read the picture of yet (the engine runs later, as a job). */
  pending: number[];
  /** Pages whose picture was tried and gave no words, and why. */
  not_read: Array<{ page: number; why: ScanNotRead }>;
  /** Mean sureness over the pages read off a picture, 0 to 100; null when none. */
  confidence: number | null;
  engine: string | null;
  /** D-351: text pages whose list numbers are drawn as small pictures, read and waiting to be read; and how many numbers were read. Absent on older reads. */
  marks?: number[];
  marks_pending?: number[];
  marks_read?: number;
}

export const emptyScans = (): ScanReport => ({ picture: [], layer: [], pending: [], not_read: [], confidence: null, engine: null });

/**
 * The one seat a layout reader takes: file in, passages out. pdf.js fills it for PDFs today; Docling,
 * OCR or a hosted reader can take it later without anything after it changing.
 */
export interface LayoutReader {
  /** Name and version, stored on every read ("pdfjs-layout@1"). */
  name: string;
  read(filePath: string): Promise<PassageRead>;
}

/** Non-whitespace characters in `s`: the unit coverage counts in, so joining runs and lines never shifts it. */
export function countChars(s: string): number {
  return s.replace(/\s+/g, "").length;
}
