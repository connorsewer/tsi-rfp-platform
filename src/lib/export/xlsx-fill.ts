import crypto from "node:crypto";
import { onPackage } from "@/lib/domain/package-files";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { answersOut } from "./answers-out";
import { package_items, requirements } from "@/lib/domain/schema";
import { sheetLayout, type QuestionnaireLayout } from "@/lib/ingest/text/xlsx";
import { cellText, columnLetter } from "@/lib/ingest/text/workbook";
import { CellWriteError, withCopyId, writeCells, type CellWrite } from "./xlsx-cells";
import { plainText, rowsAsWords } from "@/lib/text/rich";
import { exportDir, exportKey, recordEvent, reusableExport, stamp } from "./paths";
import { textForMode } from "./word-tags";
import { checkZip, XLSX_LIMITS } from "@/lib/ingest/zip-guard";
import { destinations, fillsSheet, placeInSentence } from "@/lib/extract/destinations";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { markCells, marksOf, markOnlyWrites, markWrites, type SheetMark } from "./sheet-marks";
import { fieldWrites } from "@/lib/write/answer-fields";
import { isReplaced, replacedIds } from "@/lib/ingest/replaces";

/**
 * WO-export item 2. Fill the client's own questionnaire in place: open the stored
 * file, write each answer into the cell its requirement names, and save
 * a new copy. Every other cell is left exactly as it was, and the original file
 * is never opened for writing (BR-007). D-451: the cells are written into the file's own
 * sheet XML (`xlsx-cells.ts`); exceljs only reads.
 */

/** The version of the fill's writer, in the reuse key. */
const FILL_WRITER = "fill:cells-1";
/** D-505: a working copy's own key part, so it never reuses a final file or the other way round. */
const WORKING_WRITER = "working:1";

/** Said on a row left out because its cell no longer fits the row Signet read. */
/** D-451: a row's X could not go in, because the file changed since Signet read the row or lost its sheet. */
export const MARK_READ_AGAIN = "Its mark is not in the file: the spreadsheet changed since Signet read this row. On Triage › Files and checks, press Read this file again on its row, then download it again.";
export const READ_AGAIN_ROW = "The cell for this question no longer matches the row Signet read. On Triage › Files and checks, press Read this file again on its row, then download it again.";

export const READ_AGAIN = "The buyer's spreadsheet changed since Signet read it, so its answer cells may have moved. On Triage › Files and checks, press Read this file again on its row, then download it again.";

export interface FilledCell {
  requirement_id: string;
  source_label: string | null;
  sheet: string;
  cell: string;
  characters: number;
  /** What the saved file actually holds, read back after the save. */
  read_back: string;
}

export interface UnslottedAnswer {
  requirement_id: string;
  source_label: string | null;
  requirement_text: string;
  reason: string;
}

export interface FillResult {
  path: string;
  /** D-505: a working copy's id, which the file also carries as a custom property. */
  copy_id?: string;
  original_filename: string;
  written: FilledCell[];
  unslotted: UnslottedAnswer[];
  /** Set when the last fill was served again: nothing changed, so nothing was written or recorded. */
  reused?: { cells: string[]; unslotted: string[] };
}

/**
 * D-505: what a fill is for. `final` is the buyer's file: each answer with words, approved or not (D-565), plain words, the X marks,
 * and the event Send counts. `working` is the team's copy to edit in Excel: the latest answers, drafts
 * included, with short citation markers ([S1]), its own event and name, so it can never become the
 * buyer's file or count as sent. The marks come back in D-505's second step, so a working copy leaves
 * them as the buyer's file has them.
 */
export type FillMode = "final" | "working";

/** D-505: a working copy's name says what it is, so nobody emails it to the buyer. */
export const WORKING_COPY_PREFIX = "WORKING COPY - not for the buyer - ";

/** D-505: one answer cell a working copy wrote, without its words: the kept file holds them. */
export interface WorkingCell {
  requirement_id: string;
  version: number;
  sheet: string;
  cell: string;
  /** The short Yes or No beside the answer, which the final file writes from the answer again. */
  short?: true;
}

/** D-593: a row's mark cells in a working copy and the mark it carried (null: none yet), so a mark changed in Excel comes back. */
export interface WorkingMark {
  requirement_id: string;
  sheet: string;
  cells: string[];
  base: SheetMark | null;
}

export async function fillQuestionnaire(
  db: Db,
  rfp_id: string,
  package_item_id: string,
  actor_id = "export.fillQuestionnaire",
  opts: { reuse?: boolean; mode?: FillMode } = {},
): Promise<FillResult> {
  const working = opts.mode === "working";
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`fillQuestionnaire: no package item ${package_item_id}`);
  if (item.rfp_id !== rfp_id) throw new Error("fillQuestionnaire: that questionnaire belongs to another RFP.");

  // D-565: approval never decides what goes in the buyer's file. The working copy also carries a question with no words
  // yet, so an answer typed into its empty cell comes back.
  const answers = working ? latestResponses(db, rfp_id) : answersOut(db, rfp_id);
  const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  // D-243: a question read from another of the buyer's workbooks belongs to that one's fill, not this one's.
  const fileOf = fileOfRows(db, rfp_id, all);
  const workbooks = new Set(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename })
      .from(package_items)
      .where(onPackage(rfp_id))
      .all()
      .filter((f) => f.id !== package_item_id && /\.xls[xm]?$/i.test(f.name ?? ""))
      .map((f) => f.id),
  );
  const goes = destinations(db, rfp_id);
  const rows = all
    .filter((requirement) => answers.has(requirement.requirement_id) && !workbooks.has(fileOf.get(requirement.requirement_id) ?? ""))
    .map((requirement) => ({ requirement, answer: answers.get(requirement.requirement_id)! }));

  // D-451: the cells were read from one exact file. The stored bytes and the package row must both
  // still be it before any file is served; a slot that names another file's checksum is that row's problem.
  checkZip(item.storage_reference, XLSX_LIMITS, "The buyer's spreadsheet");
  // D-524: a file a later copy replaces is not filled, whatever its name.
  if (isReplaced(item, replacedIds(db.select({ supersedes_package_item_id: package_items.supersedes_package_item_id }).from(package_items).where(onPackage(rfp_id)).all()))) throw new CellWriteError(READ_AGAIN);
  const original = fs.readFileSync(item.storage_reference);
  const bytesNow = crypto.createHash("sha256").update(original).digest("hex");
  if (item.checksum && item.checksum !== bytesNow) throw new CellWriteError(READ_AGAIN);
  const slotted = rows.filter((r) => r.requirement.answer_slot);

  // S-04: the same answers into the same workbook give the same file, so a repeat download reuses it.
  // FILL_WRITER: a file the earlier writer made is never served again.
  const original_filename = item.original_filename ?? `${item.normalized_display_name}.xlsx`;
  // D-451: the X marks are a person's word on every row of this file, answered or not.
  // D-593: a working copy carries every row's mark cells, marked or not, so a mark chosen in Excel comes back; never Additional cost.
  const marked = all.filter((r) => (working || r.sheet_mark || r.sheet_cost !== null) && marksOf(r) && !workbooks.has(fileOf.get(r.requirement_id) ?? ""));
  const event_type = working ? "export.xlsx_working_copy" : "export.xlsx_filled";
  const key = exportKey([FILL_WRITER, ...(working ? [WORKING_WRITER] : []), item.storage_reference, bytesNow, ...marked.map((r) => `${r.requirement_id}:mark:${r.sheet_mark ?? ""}:${r.sheet_cost ?? ""}:${r.answer_slot?.checksum ?? ""}:${goes.get(r.requirement_id)?.from === "suggested" ? "" : (goes.get(r.requirement_id)?.value ?? "")}`), ...rows.map((r) => `${r.requirement.requirement_id}:${r.answer.version}:${r.requirement.answer_slot ? `${r.requirement.answer_slot.sheet}!${r.requirement.answer_slot.cell}:${r.requirement.answer_slot.checksum ?? ""}:${(r.requirement.answer_slot.fields ?? []).map((f) => f.cell).join(",")}` : ""}:${goes.get(r.requirement.requirement_id)?.from === "suggested" ? "" : (goes.get(r.requirement.requirement_id)?.value ?? "")}`)]);
  if (opts.reuse) {
    const last = reusableExport(db, rfp_id, event_type, key, package_item_id);
    if (last) {
      const m = last.event.metadata as { cells?: string[]; unslotted?: string[]; copy_id?: string };
      return {
        path: last.file,
        ...(m.copy_id ? { copy_id: m.copy_id } : {}),
        original_filename,
        written: [],
        unslotted: [],
        reused: { cells: m.cells ?? [], unslotted: m.unslotted ?? [] },
      };
    }
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(item.storage_reference);
  // Slots set before checksums were kept: a row whose cell no longer fits is left out, not guessed.
  const misfits = slotsThatMoved(workbook, slotted.filter((r) => !r.requirement.answer_slot!.checksum).map((r) => r.requirement));
  for (const r of slotted) if (r.requirement.answer_slot!.checksum && r.requirement.answer_slot!.checksum !== bytesNow) misfits.add(r.requirement.requirement_id);

  const written: FilledCell[] = [];
  const unslotted: UnslottedAnswer[] = [];
  const writes: CellWrite[] = [];
  // The answer versions this file carries, so "Start from last time" reuses what went out.
  const answersWritten: string[] = [];
  // D-606: each answer's own cell, so one the file could not take is said and not counted as sent.
  const answerCells = new Map<string, Array<{ requirement: (typeof rows)[number]["requirement"]; response_item_id: string }>>();
  // D-505: which answer each cell of a working copy holds, so the copy can come back.
  const workingCells: WorkingCell[] = [];
  // D-563: which row and header each field cell is, so one left out can be said.
  const fieldCells = new Map<string, { requirement: (typeof rows)[number]["requirement"]; label: string }>();
  // One layout read per sheet, only to find the sheet's short-answer column.
  const yesNoColumn = new Map<string, number | null>();

  for (const { requirement, answer } of rows) {
    const slot = requirement.answer_slot;
    // D-243: a question a person sent elsewhere stays out of the buyer's cells, its slot or not.
    const placed = goes.get(requirement.requirement_id);
    if (slot && placed && placed.from !== "suggested" && !fillsSheet(placed)) {
      unslotted.push({ requirement_id: requirement.requirement_id, source_label: requirement.source_label, requirement_text: rowsAsWords(requirement.requirement_text), reason: `It goes in ${placeInSentence(placed.value)}, not the spreadsheet.` });
      continue;
    }
    if (slot && misfits.has(requirement.requirement_id)) {
      unslotted.push({ requirement_id: requirement.requirement_id, source_label: requirement.source_label, requirement_text: rowsAsWords(requirement.requirement_text), reason: READ_AGAIN_ROW });
      continue;
    }
    const sheet = slot ? workbook.getWorksheet(slot.sheet) : undefined;
    if (!slot || !sheet) {
      unslotted.push({
        requirement_id: requirement.requirement_id,
        source_label: requirement.source_label,
        requirement_text: rowsAsWords(requirement.requirement_text),
        reason: slot ? `The spreadsheet has no sheet named "${slot.sheet}".` : placed?.noCell ? "It is set to go in the spreadsheet, but it has no cell there, so it is in the Word document." : "This requirement has no answer slot, so it belongs in the Word document.",
      });
      continue;
    }

    // D-060: the buyer's cell gets the words: no bold or italic marks, no citation markers.
    // D-505: the working copy keeps short markers, so accepting an edit keeps every citation.
    const shipped = textForMode(plainText(answer.response_text), working ? "w" : "s");
    writes.push({ sheet: slot.sheet, cell: slot.cell, text: shipped });
    workingCells.push({ requirement_id: requirement.requirement_id, version: answer.version, sheet: slot.sheet, cell: slot.cell });
    answersWritten.push(answer.response_item_id);
    const at = `${slot.sheet}!${slot.cell}`;
    answerCells.set(at, [...(answerCells.get(at) ?? []), { requirement, response_item_id: answer.response_item_id }]);
    written.push({
      requirement_id: requirement.requirement_id,
      source_label: requirement.source_label,
      sheet: slot.sheet,
      cell: slot.cell,
      characters: shipped.length,
      read_back: "",
    });

    // D-563: the row's other cells, each under the buyer's header, in the final file only: a working copy comes back by its
    // answer cells alone. Merged or formula cells, and a cell that already holds the buyer's words, are left out and said;
    // an empty value writes nothing.
    if (!working)
      for (const f of fieldWrites(requirement, answer)) {
        writes.push({ sheet: slot.sheet, cell: f.cell, text: f.text, only_empty: true });
        fieldCells.set(`${slot.sheet}!${f.cell}`, { requirement, label: f.label });
        written.push({ requirement_id: requirement.requirement_id, source_label: requirement.source_label, sheet: slot.sheet, cell: f.cell, characters: f.text.length, read_back: "" });
      }

    if (requirement.response_type !== "yes_no") continue;
    if (!yesNoColumn.has(slot.sheet)) yesNoColumn.set(slot.sheet, sheetLayout(sheet)?.yes_no_column ?? null);
    const column = yesNoColumn.get(slot.sheet);
    const short = shortAnswer(shipped);
    if (!column || !short) continue;
    const row = sheet.getCell(slot.cell).row;
    const shortCell = `${columnLetter(column)}${row}`;
    // D-593: a mark's cell holds the person's mark, never the answer's first word.
    if (slot.marks && [slot.marks.partial, slot.marks.fully, slot.marks.no].includes(shortCell)) continue;
    writes.push({ sheet: slot.sheet, cell: shortCell, text: short });
    workingCells.push({ requirement_id: requirement.requirement_id, version: answer.version, sheet: slot.sheet, cell: shortCell, short: true });
    written.push({
      requirement_id: requirement.requirement_id,
      source_label: requirement.source_label,
      sheet: slot.sheet,
      cell: shortCell,
      characters: short.length,
      read_back: "",
    });
  }

  // D-451: the X marks. Only on a row read from this exact file, in a sheet it has, and not sent elsewhere.
  // A mark goes in whether or not the row's answer is approved: the X is the person's own claim.
  const workingMarks: WorkingMark[] = [];
  for (const r of marked) {
    const slot = r.answer_slot!;
    const placed = goes.get(r.requirement_id);
    if (placed && placed.from !== "suggested" && !fillsSheet(placed)) continue;
    if (slot.checksum !== bytesNow || !workbook.getWorksheet(slot.sheet)) {
      // Said once per row: an answer the same row could not place already says to read the file again.
      if ((!working || r.sheet_mark) && !unslotted.some((u) => u.requirement_id === r.requirement_id)) unslotted.push({ requirement_id: r.requirement_id, source_label: r.source_label, requirement_text: rowsAsWords(r.requirement_text), reason: MARK_READ_AGAIN });
      continue;
    }
    for (const m of working ? markOnlyWrites(r) : markWrites(r)) {
      writes.push({ sheet: slot.sheet, cell: m.cell, text: m.text, mark: true });
      if (m.text) written.push({ requirement_id: r.requirement_id, source_label: r.source_label, sheet: slot.sheet, cell: m.cell, characters: m.text.length, read_back: "" });
    }
    if (working) workingMarks.push({ requirement_id: r.requirement_id, sheet: slot.sheet, cells: markCells(marksOf(r)!), base: r.sheet_mark });
  }

  // BR-007: the original filename survives into the export's name.
  const file = path.join(exportDir(rfp_id), `${stamp()}-${working ? WORKING_COPY_PREFIX : ""}${original_filename}`);
  const out = await writeCells(original, writes);
  const copy_id = working ? crypto.randomUUID() : undefined;
  fs.writeFileSync(file, copy_id ? await withCopyId(out.file, copy_id) : out.file);
  // A short Yes or No that could not go in (merged, or a formula) is not in the file, so it is not listed as written.
  const left = new Set(out.skipped.map((k) => `${k.sheet}!${k.cell}`));
  for (const k of out.skipped) {
    // Two answers slotted to one cell give two skipped writes, so each takes the next answer for that cell.
    const a = answerCells.get(`${k.sheet}!${k.cell}`)?.shift();
    if (a) {
      const next = k.too_long ? "Shorten it, then download again." : "Type this answer into the buyer's spreadsheet by hand.";
      unslotted.push({ requirement_id: a.requirement.requirement_id, source_label: a.requirement.source_label, requirement_text: rowsAsWords(a.requirement.requirement_text), reason: `The answer's cell (${k.cell}) is not in the file: ${k.reason} ${next}` });
      const i = answersWritten.indexOf(a.response_item_id);
      if (i >= 0) answersWritten.splice(i, 1);
      continue;
    }
    const f = fieldCells.get(`${k.sheet}!${k.cell}`);
    if (f) unslotted.push({ requirement_id: f.requirement.requirement_id, source_label: f.requirement.source_label, requirement_text: rowsAsWords(f.requirement.requirement_text), reason: k.held ? `${f.label} (${k.cell}) holds the buyer's words, so Signet left it.` : `${f.label} (${k.cell}) is not in the file: ${k.reason} Type it into the buyer's spreadsheet by hand.` });
  }
  for (let i = written.length - 1; i >= 0; i--) if (left.has(`${written[i].sheet}!${written[i].cell}`)) written.splice(i, 1);
  for (let i = workingCells.length - 1; i >= 0; i--) if (left.has(`${workingCells[i].sheet}!${workingCells[i].cell}`)) workingCells.splice(i, 1);

  // Read back from the saved file, not from the workbook still in memory.
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.readFile(file);
  for (const w of written) w.read_back = cellText(saved.getWorksheet(w.sheet)!.getCell(w.cell));

  recordEvent(db, {
    rfp_id,
    event_type,
    actor_id,
    correlation_id: `export-${rfp_id}`,
    related_object_type: "package_item",
    related_object_id: package_item_id,
    metadata: {
      path: path.relative(process.cwd(), file),
      original_filename,
      cells_written: written.length,
      cells: written.map((w) => `${w.sheet}!${w.cell}`),
      unslotted: unslotted.map((u) => u.source_label ?? u.requirement_id),
      key,
      response_item_ids: answersWritten,
      // D-505: the copy's id and which answer each cell holds. The words stay in the kept file, not in the record.
      ...(copy_id ? { copy_id, working_cells: workingCells, working_marks: workingMarks.filter((w) => !w.cells.some((c) => left.has(`${w.sheet}!${c}`))), checksum: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") } : {}),
    },
  });

  return { path: file, ...(copy_id ? { copy_id } : {}), original_filename, written, unslotted };
}

/** The short answer is taken from the text, never invented. No leading yes or no means no short answer. */
function shortAnswer(response_text: string): string | null {
  const match = /^\s*(yes|no)\b/i.exec(response_text);
  return match ? match[1][0].toUpperCase() + match[1].slice(1).toLowerCase() : null;
}

/**
 * D-451. For slots kept before checksums were: the ones whose cell no longer fits. A slot fits when its
 * sheet still heads its question and answer columns where the read found them, and its row still holds
 * the requirement's words. A cell of fewer than 12 characters ("1", "N/A") proves nothing, so it does not fit.
 */
function slotsThatMoved(workbook: ExcelJS.Workbook, rows: Array<{ requirement_id: string; requirement_text: string; answer_slot: { sheet: string; cell: string } | null }>): Set<string> {
  const layouts = new Map<string, QuestionnaireLayout | null>();
  const moved = new Set<string>();
  for (const r of rows) {
    const slot = r.answer_slot!;
    const sheet = workbook.getWorksheet(slot.sheet);
    if (!sheet) {
      moved.add(r.requirement_id);
      continue;
    }
    if (!layouts.has(slot.sheet)) layouts.set(slot.sheet, sheetLayout(sheet));
    const layout = layouts.get(slot.sheet);
    const cell = sheet.getCell(slot.cell);
    if (!layout || layout.answer_column !== Number(cell.col) || !layout.question_rows.includes(Number(cell.row))) {
      moved.add(r.requirement_id);
      continue;
    }
    const asked = sameWords(cellText(sheet.getRow(Number(cell.row)).getCell(layout.question_column)));
    const stored = sameWords(rowsAsWords(r.requirement_text));
    if (asked.length < 12 || !stored.includes(asked)) moved.add(r.requirement_id);
  }
  return moved;
}

const sameWords = (text: string) => text.normalize("NFKC").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
