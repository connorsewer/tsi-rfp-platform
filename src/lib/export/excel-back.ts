import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_imports, package_items, requirements, response_items, workflow_events, type ExcelBackCounts } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { propose, proposedBefore, type Proposal } from "@/lib/changes/proposed";
import { withoutFigures } from "@/lib/exhibits/figures";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { cellText } from "@/lib/ingest/text/workbook";
import { sheetLayout } from "@/lib/ingest/text/xlsx";
import { checkZip, ROUND_TRIP_LIMITS, ZipTooLargeError } from "@/lib/ingest/zip-guard";
import { FORMATTING_LOST, placeEdit, sameCell } from "./place-edit";
import { copyIdOf, parseRef } from "./xlsx-cells";
import type { WorkingCell } from "./xlsx-fill";

/**
 * D-505. An Excel working copy coming back. Signet finds the copy it made (by the id the file
 * carries, or else by the words in its cells), finds each answer's row again (by the question's
 * words, so inserted, deleted and sorted rows still match), and keeps one proposed change per
 * answer whose words changed. Nothing changes an answer until a person accepts it. Everything
 * else Excel can do to a cell is listed, never guessed: a cleared answer, a formula, date or
 * number in an answer's place, a row that matches no question, typing outside the answers, a
 * short Yes or No that no longer agrees with its answer, and comments. The final file is always
 * made again from the buyer's original and the approved answers, so nothing listed reaches it.
 */

/** One cell the copy brought back that is listed, not proposed. Refs only: the words outside the answers stay in the kept file. */
export type ExcelListed = ExcelBackCounts["items"][number];

export type ExcelBackSummary = ExcelBackCounts;

export type ExcelBackResult =
  | { ok: true; document_import_id: string; found: number; unchanged: number; changed: number; excel: ExcelBackSummary }
  | { ok: false; message: string };

/** Ends every refusal: what to do next. */
const DOWNLOAD_AGAIN = "On Send, choose Work in Excel › Download for Excel, make the edits in that file, and bring it back.";
const SAVE_AS_XLSX = "In Excel, choose File › Save As › Excel Workbook (.xlsx), then bring that file back.";
export const NOT_XLSX = `Signet brings back Excel workbooks (.xlsx) only. ${SAVE_AS_XLSX}`;
export const OLD_OR_LOCKED = `This file is protected with a password, or saved in the old Excel format. Remove the password (File › Info › Protect Workbook), or ${SAVE_AS_XLSX.replace(/^In Excel, choose/, "choose")}`;
export const UNSAFE = `Signet cannot open this file safely. ${SAVE_AS_XLSX}`;
export const NOT_A_COPY = `This file is not a working copy Signet made. ${DOWNLOAD_AGAIN}`;
export const BLANK_ORIGINAL = `This is the buyer's blank spreadsheet, not a working copy. ${DOWNLOAD_AGAIN}`;
export const FINAL_FILE = `This is the final file made for the buyer, not a working copy. ${DOWNLOAD_AGAIN}`;
export const TOO_DIFFERENT = `Most answers in this file differ from the copy it came from, so Signet brought nothing back rather than propose a page of changes. Check that this is the right file. ${DOWNLOAD_AGAIN}`;

/** The legacy Office header: an .xls, or an .xlsx Excel locked with a password. */
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);

const sameWords = (text: string) => text.normalize("NFKC").replace(/ /g, " ").replace(/\s+/g, " ").trim().toLowerCase();

export interface CopyMade {
  event_id: string;
  package_item_id: string;
  file: string;
  cells: WorkingCell[];
  copy_id: string;
}

/** The working copies Signet made for this RFP, newest first, whose kept file is still there. */
function copiesOf(db: Db, rfp_id: string): CopyMade[] {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "export.xlsx_working_copy")))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .flatMap((e) => {
      const m = (e.metadata ?? {}) as { path?: string; copy_id?: string; working_cells?: WorkingCell[] };
      const file = m.path ? path.resolve(m.path) : "";
      if (!m.copy_id || !m.working_cells || !e.related_object_id || !file || !fs.existsSync(file)) return [];
      return [{ event_id: e.event_id, package_item_id: e.related_object_id, file, cells: m.working_cells, copy_id: m.copy_id }];
    });
}

/** Every text cell's words in a workbook, for matching a copy that lost its id. */
function wordsIn(book: ExcelJS.Workbook): Set<string> {
  const out = new Set<string>();
  book.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((cell) => {
    const w = sameWords(cellText(cell));
    if (w.length >= 12) out.add(w);
  })));
  return out;
}

/** A row's question words in a sheet, by the question column the copy's layout names. */
const questionAt = (sheet: ExcelJS.Worksheet, row: number, col: number) => sameWords(cellText(sheet.getRow(row).getCell(col)));

/** Excel's own kind of value in a cell: words come back, a formula, date or number is listed. */
function isText(cell: ExcelJS.Cell): boolean {
  if (cell.formula) return false;
  const v = cell.value;
  if (v == null || typeof v === "string") return true;
  if (v instanceof Date || typeof v === "number" || typeof v === "boolean") return false;
  return typeof v === "object" && ("richText" in v || "text" in v);
}

export interface ExcelBackInput {
  rfp_id: string;
  /** The buyer's workbook the person pressed Bring back on; a copy of another workbook is refused. */
  package_item_id?: string;
  file_name: string;
  buffer: Buffer;
}

/** What an Excel copy holds, read and matched but not kept: Ask's card says it before anything is stored. */
export type ExcelRead = { ok: true; copy: CopyMade; read: Read; checksum: string } | { ok: false; message: string };

/** Reads an edited working copy and records one proposed change per answer whose words changed. */
export async function importExcelCopy(db: Db, input: ExcelBackInput & { actor_id: string; now?: Date }): Promise<ExcelBackResult> {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to bring the file back." };
  const r = await readExcelCopy(db, input);
  if (!r.ok) return r;
  const { copy, read, checksum } = r;

  // The file is kept as it came back, next to the RFP's other uploads.
  const now = input.now ?? new Date();
  const dir = path.join(process.cwd(), "data", "uploads", input.rfp_id);
  fs.mkdirSync(dir, { recursive: true });
  const safe = path.basename(input.file_name).replace(/[^\w.\- ()]+/g, "_").slice(-120) || "copy.xlsx";
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${safe}`);
  fs.writeFileSync(file, input.buffer);

  const summary = { found: read.found, unchanged: read.unchanged, changed: read.proposals.length, unknown: 0, excel: read.excel };
  const row = db.transaction((tx) => {
    const imp = tx
      .insert(document_imports)
      .values({ rfp_id: input.rfp_id, file_name: path.basename(input.file_name), file_path: path.relative(process.cwd(), file), checksum, uploaded_by: input.actor_id, uploaded_at: now.toISOString(), summary, kind: "excel", package_item_id: copy.package_item_id })
      .returning()
      .get();
    recordEvent(tx, {
      correlation_id: `import-${imp.document_import_id}`,
      rfp_id: input.rfp_id,
      event_type: "document_import.uploaded",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "document_import",
      related_object_id: imp.document_import_id,
      metadata: { file_name: imp.file_name, checksum, kind: "excel", copy_id: copy.copy_id, from_event: copy.event_id, found: summary.found, unchanged: summary.unchanged, changed: summary.changed, ...countsOf(read.excel) },
    });
    propose(txDb(tx), { rfp_id: input.rfp_id, source: "excel", actor_id: input.actor_id, proposals: read.proposals, batch_id: imp.document_import_id, now });
    return imp;
  });
  return { ok: true, document_import_id: row.document_import_id, found: summary.found, unchanged: summary.unchanged, changed: summary.changed, excel: read.excel };
}

/** The checks, the copy it came from and its answers, read without keeping anything. */
export async function readExcelCopy(db: Db, input: ExcelBackInput): Promise<ExcelRead> {
  if (!/\.xlsx$/i.test(input.file_name)) return { ok: false, message: NOT_XLSX };
  // Before any reader opens it: the old header, the size of what it unpacks to, and no part that declares its own entities.
  if (input.buffer.subarray(0, 4).equals(OLE)) return { ok: false, message: OLD_OR_LOCKED };
  let zip: JSZip;
  try {
    checkZip(input.buffer, ROUND_TRIP_LIMITS, "This Excel file");
    zip = await JSZip.loadAsync(input.buffer);
  } catch (err) {
    return { ok: false, message: err instanceof ZipTooLargeError ? err.message : NOT_XLSX };
  }
  for (const name of Object.keys(zip.files)) {
    if (!/\.(xml|rels)$/i.test(name)) continue;
    if (/<!DOCTYPE/i.test(await zip.files[name].async("string"))) return { ok: false, message: UNSAFE };
  }
  const checksum = createHash("sha256").update(input.buffer).digest("hex");
  const back = new ExcelJS.Workbook();
  try {
    await back.xlsx.load(input.buffer as unknown as ArrayBuffer);
  } catch {
    return { ok: false, message: NOT_XLSX };
  }

  // Which copy this is: the id it carries, or else (a save that dropped it) the kept copy whose words it shares most.
  const copies = copiesOf(db, input.rfp_id).filter((c) => !input.package_item_id || c.package_item_id === input.package_item_id);
  const id = await copyIdOf(zip);
  let copy = id ? copies.find((c) => c.copy_id === id) : undefined;
  if (id && !copy) return { ok: false, message: NOT_A_COPY };
  if (!copy) {
    const items = db.select({ checksum: package_items.checksum }).from(package_items).where(eq(package_items.rfp_id, input.rfp_id)).all();
    if (items.some((i) => i.checksum === checksum)) return { ok: false, message: BLANK_ORIGINAL };
    if (finalFillNamed(db, input.rfp_id, input.file_name)) return { ok: false, message: FINAL_FILE };
    const theirs = wordsIn(back);
    let best: { copy: CopyMade; share: number } | null = null;
    for (const c of copies.slice(0, 10)) {
      const kept = new ExcelJS.Workbook();
      await kept.xlsx.readFile(c.file);
      const ours = [...wordsIn(kept)];
      const share = ours.length ? ours.filter((w) => theirs.has(w)).length / ours.length : 0;
      if (share > (best?.share ?? 0)) best = { copy: c, share };
    }
    if (!best || best.share < 0.5) return { ok: false, message: finalFillNamed(db, input.rfp_id, input.file_name) ? FINAL_FILE : NOT_A_COPY };
    copy = best.copy;
  }
  if (input.package_item_id && copy.package_item_id !== input.package_item_id) return { ok: false, message: NOT_A_COPY };

  const kept = new ExcelJS.Workbook();
  await kept.xlsx.readFile(copy.file);
  const read = readBack(db, input.rfp_id, copy, kept, back);
  if (read.tooDifferent) return { ok: false, message: TOO_DIFFERENT };
  return { ok: true, copy, read, checksum };
}

const countsOf = (e: ExcelBackSummary) => ({ cleared: e.cleared, not_text: e.not_text, unmatched: e.unmatched, outside: e.outside, short_disagrees: e.short_disagrees, comments: e.comments });

/** Whether a final file Signet made for the buyer carried this name. */
function finalFillNamed(db: Db, rfp_id: string, file_name: string): boolean {
  const base = path.basename(file_name);
  return db
    .select({ m: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "export.xlsx_filled")))
    .all()
    .some((e) => path.basename(String((e.m as { path?: string } | null)?.path ?? "")) === base);
}

export interface Read {
  found: number;
  unchanged: number;
  proposals: Proposal[];
  excel: ExcelBackSummary;
  tooDifferent: boolean;
}

/** The rows of a sheet in the copy that came back, by their question words, for finding a moved row. */
function rowsByQuestion(sheet: ExcelJS.Worksheet, col: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  sheet.eachRow((row, n) => {
    const w = sameWords(cellText(row.getCell(col)));
    if (w) out.set(w, [...(out.get(w) ?? []), n]);
  });
  return out;
}

function readBack(db: Db, rfp_id: string, copy: CopyMade, kept: ExcelJS.Workbook, back: ExcelJS.Workbook): Read {
  const items: ExcelListed[] = [];
  const proposals: Proposal[] = [];
  let unchanged = 0;
  let found = 0;
  let changedOrLost = 0;

  // Every answer slot of this workbook: the cells the copy wrote, and the empty ones a person may have typed into.
  const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  const fileOf = fileOfRows(db, rfp_id, all);
  const byId = new Map(all.map((r) => [r.requirement_id, r]));
  const wrote = new Map(copy.cells.filter((c) => !c.short).map((c) => [c.requirement_id, c]));
  const shorts = copy.cells.filter((c) => c.short);
  // A slot belongs to this workbook when its row was read from it, or its cell was read from these exact bytes (D-451).
  const bytes = db.select({ checksum: package_items.checksum }).from(package_items).where(eq(package_items.package_item_id, copy.package_item_id)).get()?.checksum;
  const ofThis = (r: (typeof all)[number]) => fileOf.get(r.requirement_id) === copy.package_item_id || (!!bytes && r.answer_slot?.checksum === bytes);
  const slots = all
    .filter((r) => r.answer_slot && (wrote.has(r.requirement_id) || ofThis(r)))
    .map((r) => ({ requirement: r, sheet: r.answer_slot!.sheet, cell: wrote.get(r.requirement_id)?.cell ?? r.answer_slot!.cell, version: wrote.get(r.requirement_id)?.version ?? 0 }));

  // Per sheet: the copy's layout (its question column), and the rows of the file that came back by their question words.
  const layouts = new Map<string, { question: number; rows: Map<string, number[]> } | null>();
  const layoutOf = (name: string) => {
    if (!layouts.has(name)) {
      const ours = kept.getWorksheet(name);
      const theirs = back.getWorksheet(name);
      const layout = ours ? sheetLayout(ours) : null;
      layouts.set(name, layout && theirs ? { question: layout.question_column, rows: rowsByQuestion(theirs, layout.question_column) } : null);
    }
    return layouts.get(name)!;
  };
  // Where each of the copy's rows went in the file that came back, per sheet.
  const moved = new Map<string, Map<number, number>>();
  const rowOf = (sheet: string, row: number): number | null => {
    const layout = layoutOf(sheet);
    const ours = kept.getWorksheet(sheet);
    const theirs = back.getWorksheet(sheet);
    if (!layout || !ours || !theirs) return null;
    const asked = questionAt(ours, row, layout.question);
    if (!asked) return null;
    // The same row when it still asks the same question; else the one row that does.
    const at = questionAt(theirs, row, layout.question) === asked ? row : (layout.rows.get(asked)?.length === 1 ? layout.rows.get(asked)![0] : null);
    if (at !== null) moved.set(sheet, (moved.get(sheet) ?? new Map()).set(row, at));
    return at;
  };

  for (const s of slots) {
    const at = parseRef(s.cell);
    const ours = kept.getWorksheet(s.sheet);
    const theirs = back.getWorksheet(s.sheet);
    if (!at || !ours) continue;
    found += s.version ? 1 : 0;
    const row = theirs ? rowOf(s.sheet, at.row) : null;
    if (row === null) {
      if (s.version) {
        items.push({ kind: "unmatched", sheet: s.sheet, cell: s.cell, requirement_id: s.requirement.requirement_id });
        changedOrLost++;
      }
      continue;
    }
    const wroteText = cellText(ours.getCell(at.row, at.col));
    const cell = theirs!.getCell(row, at.col);
    const cellRef = `${cell.address}`;
    const text = cellText(cell);
    if (sameCell(text, wroteText)) {
      if (s.version) unchanged++;
      continue;
    }
    if (!isText(cell) || /^\s*=/.test(text)) {
      items.push({ kind: "not_text", sheet: s.sheet, cell: cellRef, requirement_id: s.requirement.requirement_id });
      continue;
    }
    if (!text.trim()) {
      // An answer cannot be empty in Signet; Send back is the way to return one.
      items.push({ kind: "cleared", sheet: s.sheet, cell: cellRef, requirement_id: s.requirement.requirement_id });
      changedOrLost++;
      continue;
    }
    const req = s.requirement;
    const base = s.version ? db.select().from(response_items).where(and(eq(response_items.requirement_id, req.requirement_id), eq(response_items.version, s.version))).get() : undefined;
    const latest = db.select({ v: response_items.version }).from(response_items).where(eq(response_items.requirement_id, req.requirement_id)).orderBy(desc(response_items.version)).get()?.v ?? 0;
    const baseWords = base ? withoutFigures(base.response_text) : "";
    const placed = base ? placeEdit(baseWords, wroteText, text) : { text: text.trim(), formatting_lost: false };
    if (proposedBefore(db, req.requirement_id, placed.text)) {
      unchanged++;
      continue;
    }
    changedOrLost++;
    proposals.push({
      target_type: "response_item",
      target_id: req.requirement_id,
      base_version: s.version,
      base_text: baseWords,
      current_version: latest,
      proposed_text: placed.text,
      authors: [],
      ...(placed.formatting_lost ? { reason: FORMATTING_LOST } : {}),
    });
  }

  // The short Yes or No beside an answer: the final file writes it from the answer again, so a change here is only said.
  for (const s of shorts) {
    const at = parseRef(s.cell);
    const ours = kept.getWorksheet(s.sheet);
    const theirs = back.getWorksheet(s.sheet);
    if (!at || !ours || !theirs) continue;
    const row = rowOf(s.sheet, at.row);
    if (row === null) continue;
    if (!sameCell(cellText(theirs.getCell(row, at.col)), cellText(ours.getCell(at.row, at.col)))) items.push({ kind: "short_disagrees", sheet: s.sheet, cell: theirs.getCell(row, at.col).address, requirement_id: s.requirement_id });
  }

  // Typing outside the answers: on each matched row, any other cell that changed; any row or column the copy did not have.
  const answerCols = new Map<string, Set<number>>();
  for (const s of [...slots.map((x) => ({ sheet: x.sheet, cell: x.cell })), ...shorts]) {
    const at = parseRef(s.cell);
    if (at) answerCols.set(s.sheet, (answerCols.get(s.sheet) ?? new Set()).add(at.col));
  }
  let comments = 0;
  back.eachSheet((theirs) => {
    const ours = kept.getWorksheet(theirs.name);
    if (!ours) {
      theirs.eachRow((row) => row.eachCell((cell) => {
        if (cellText(cell).trim()) items.push({ kind: "outside", sheet: theirs.name, cell: cell.address });
      }));
      return;
    }
    const rows = moved.get(theirs.name) ?? new Map<number, number>();
    const mapped = new Map([...rows].map(([o, t]) => [t, o]));
    // The copy's rows whose question now sits on another row: what stands at their old place is new.
    const left = new Set([...rows].filter(([o, t]) => o !== t).map(([o]) => o));
    const cols = answerCols.get(theirs.name) ?? new Set<number>();
    theirs.eachRow((row, n) => {
      const from = mapped.get(n) ?? (left.has(n) ? null : n);
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        if (cell.note && !(from && ours.getCell(from, col).note)) {
          comments++;
          items.push({ kind: "comment", sheet: theirs.name, cell: cell.address });
        }
        if (cols.has(col) && from !== null && mapped.has(n)) return;
        const was = from ? cellText(ours.getCell(from, col)) : "";
        if (!sameCell(cellText(cell), was)) items.push({ kind: "outside", sheet: theirs.name, cell: cell.address });
      });
    });
  });

  const excel: ExcelBackSummary = {
    cleared: items.filter((i) => i.kind === "cleared").length,
    not_text: items.filter((i) => i.kind === "not_text").length,
    unmatched: items.filter((i) => i.kind === "unmatched").length,
    outside: items.filter((i) => i.kind === "outside").length,
    short_disagrees: items.filter((i) => i.kind === "short_disagrees").length,
    comments,
    items,
  };
  // Most answers differ or are gone: the wrong file, not a page of edits.
  const tooDifferent = found >= 4 && changedOrLost > found / 2 && excel.unmatched > found / 4;
  return { found, unchanged, proposals, excel, tooDifferent };
}

/** The buyer's workbook a working copy came from, and its name, for the page and Ask. */
export function excelImportsFor(db: Db, rfp_id: string) {
  return db
    .select()
    .from(document_imports)
    .where(and(eq(document_imports.rfp_id, rfp_id), eq(document_imports.kind, "excel")))
    .orderBy(desc(document_imports.uploaded_at))
    .all();
}

/** What each listed cell says on the review page, in Signet's words: why it did not come back as a change. */
export const LISTED_WORDS: Record<ExcelListed["kind"], string> = {
  cleared: "Answer emptied in Excel. Signet keeps the answer; to return a question, use Send back.",
  not_text: "A number, date or formula in the answer's place. Only words come back; type the answer as words.",
  unmatched: "This question's row was not found in the file. Check the row was not deleted or its question changed.",
  outside: "Typed outside the answers. It does not change any answer and does not go in the final file.",
  short_disagrees: "The short Yes or No was changed. The final file writes it from the answer, so change the answer if it is wrong.",
  comment: "A comment added in Excel. Read it in the file; comments do not come back.",
};
