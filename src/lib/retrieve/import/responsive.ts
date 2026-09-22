import fs from "node:fs";
import ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/xlsx";

/**
 * Responsive export reader (WO-retrieve item 2). Three .xlsx files, one sheet
 * `Answer Library`, 8 columns, 3,364 data rows. **Header order differs per
 * file** (recon §2), so columns are resolved by header name, never by index.
 * Streamed with `WorkbookReader`, one file at a time: the largest is 19 MB.
 */

export interface ResponsiveRecord {
  id: string;
  question: string;
  alternate_questions: string;
  answer: string;
  tags: string;
  used_count: number | null;
  last_used_date: string | null;
  created_date: string | null;
}

/** Header name -> record field. Headers are matched case-insensitively after trimming. */
const COLUMNS: Record<string, keyof ResponsiveRecord> = {
  "id": "id",
  "question": "question",
  "alternate questions": "alternate_questions",
  "answer_response": "answer",
  "tags": "tags",
  "used count (cannot update)": "used_count",
  "last used date": "last_used_date",
  "created date": "created_date",
};

const norm = (s: string) => s.trim().toLowerCase();

/** header row values (1-indexed, as exceljs gives them) -> column index per field. */
export function mapHeader(values: Array<string | undefined>): Map<keyof ResponsiveRecord, number> {
  const out = new Map<keyof ResponsiveRecord, number>();
  values.forEach((raw, i) => {
    if (!raw) return;
    const field = COLUMNS[norm(raw)];
    if (field) out.set(field, i);
  });
  return out;
}

function dateOnly(s: string): string | null {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : s;
}

/** Builds a record from a row, given the header map. Exported for the order-independence test. */
export function toRecord(header: Map<keyof ResponsiveRecord, number>, cell: (i: number) => string): ResponsiveRecord | null {
  const at = (field: keyof ResponsiveRecord) => {
    const i = header.get(field);
    return i === undefined ? "" : cell(i).trim();
  };
  const id = at("id");
  if (!id) return null;
  const used = at("used_count");
  return {
    id,
    question: at("question"),
    alternate_questions: at("alternate_questions"),
    answer: at("answer"),
    tags: at("tags"),
    used_count: used === "" ? null : Number(used.replace(/,/g, "")),
    last_used_date: dateOnly(at("last_used_date")),
    created_date: dateOnly(at("created_date")),
  };
}

function* rowsOf(sheet: ExcelJS.Worksheet): Generator<ExcelJS.Row> {
  for (let r = 1; r <= sheet.rowCount; r++) yield sheet.getRow(r);
}

/** Yields records from an async or sync row source, resolving the header row by name. */
async function* recordsFromRows(rows: AsyncIterable<ExcelJS.Row> | Iterable<ExcelJS.Row>): AsyncGenerator<ResponsiveRecord> {
  let header: Map<keyof ResponsiveRecord, number> | null = null;
  for await (const row of rows) {
    const values = row.values as Array<string | undefined>;
    if (!header) {
      header = mapHeader(values.map((v) => (v == null ? undefined : String(v))));
      if (!header.has("id")) header = null; // title or blank row before the real header
      continue;
    }
    const rec = toRecord(header, (i) => cellText(row.getCell(i)));
    if (rec) yield rec;
  }
}

/** Below this size the whole-file reader is cheap and avoids the streaming reader's race (see below). */
const STREAM_THRESHOLD_BYTES = 2 * 1024 * 1024;

/**
 * Reads one .xlsx. Files over 2 MB stream through `WorkbookReader` (the real exports are 9–28 MB).
 * Small files use the in-memory reader: exceljs's streaming reader has a race on small,
 * exceljs-written workbooks where a worksheet entry arrives before workbook.xml and
 * `_parseWorksheet` throws "Cannot read properties of undefined (reading 'sheets')".
 */
export async function* readResponsiveFile(file: string): AsyncGenerator<ResponsiveRecord> {
  const size = fs.statSync(file).size;
  if (size >= STREAM_THRESHOLD_BYTES) {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(file, { entries: "emit", sharedStrings: "cache", worksheets: "emit", styles: "ignore" });
    for await (const sheet of reader) yield* recordsFromRows(sheet as unknown as AsyncIterable<ExcelJS.Row>);
    return;
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  for (const sheet of workbook.worksheets) yield* recordsFromRows(rowsOf(sheet));
}

/** Streams the three files in order. */
export async function* readResponsive(files: string[]): AsyncGenerator<ResponsiveRecord> {
  for (const file of files) yield* readResponsiveFile(file);
}
