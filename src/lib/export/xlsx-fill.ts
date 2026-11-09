import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements } from "@/lib/domain/schema";
import { cellText, columnLetter, sheetLayout, type QuestionnaireLayout } from "@/lib/ingest/text/xlsx";
import { CellWriteError, writeCells, type CellWrite } from "./xlsx-cells";
import { plainText, rowsAsWords } from "@/lib/text/rich";
import { exportDir, exportKey, recordEvent, reusableExport, stamp } from "./paths";
import { textForMode } from "./word-tags";
import { checkZip, XLSX_LIMITS } from "@/lib/ingest/zip-guard";
import { destinations, fillsSheet, placeInSentence } from "@/lib/extract/destinations";
import { fileOfRows } from "@/lib/extract/list-confirm";

/**
 * WO-export item 2. Fill the client's own questionnaire in place: open the stored
 * file, write each approved answer into the cell its requirement names, and save
 * a new copy. Every other cell is left exactly as it was, and the original file
 * is never opened for writing (BR-007). D-451: the cells are written into the file's own
 * sheet XML (`xlsx-cells.ts`); exceljs only reads.
 */

/** Said when the cells Signet read no longer match the stored workbook. */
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
  original_filename: string;
  written: FilledCell[];
  unslotted: UnslottedAnswer[];
  /** Set when the last fill was served again: nothing changed, so nothing was written or recorded. */
  reused?: { cells: string[]; unslotted: string[] };
}

export async function fillQuestionnaire(
  db: Db,
  rfp_id: string,
  package_item_id: string,
  actor_id = "export.fillQuestionnaire",
  opts: { reuse?: boolean } = {},
): Promise<FillResult> {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!item) throw new Error(`fillQuestionnaire: no package item ${package_item_id}`);
  if (item.rfp_id !== rfp_id) throw new Error("fillQuestionnaire: that questionnaire belongs to another RFP.");

  const approved = latestResponses(db, rfp_id, { approvedOnly: true });
  const all = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
  // D-243: a question read from another of the buyer's workbooks belongs to that one's fill, not this one's.
  const fileOf = fileOfRows(db, rfp_id, all);
  const workbooks = new Set(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename })
      .from(package_items)
      .where(eq(package_items.rfp_id, rfp_id))
      .all()
      .filter((f) => f.id !== package_item_id && /\.xls[xm]?$/i.test(f.name ?? ""))
      .map((f) => f.id),
  );
  const goes = destinations(db, rfp_id);
  const rows = all
    .filter((requirement) => approved.has(requirement.requirement_id) && !workbooks.has(fileOf.get(requirement.requirement_id) ?? ""))
    .map((requirement) => ({ requirement, answer: approved.get(requirement.requirement_id)! }));

  // S-04: the same approved answers into the same workbook give the same file, so a repeat download reuses it.
  const original_filename = item.original_filename ?? `${item.normalized_display_name}.xlsx`;
  const key = exportKey([item.storage_reference, item.checksum ?? "", ...rows.map((r) => `${r.requirement.requirement_id}:${r.answer.version}:${r.requirement.answer_slot ? `${r.requirement.answer_slot.sheet}!${r.requirement.answer_slot.cell}` : ""}:${goes.get(r.requirement.requirement_id)?.from === "suggested" ? "" : (goes.get(r.requirement.requirement_id)?.value ?? "")}`)]);
  if (opts.reuse) {
    const last = reusableExport(db, rfp_id, "export.xlsx_filled", key, package_item_id);
    if (last) {
      const m = last.event.metadata as { cells?: string[]; unslotted?: string[] };
      return {
        path: last.file,
        original_filename,
        written: [],
        unslotted: [],
        reused: { cells: m.cells ?? [], unslotted: m.unslotted ?? [] },
      };
    }
  }

  checkZip(item.storage_reference, XLSX_LIMITS, "The buyer's spreadsheet");
  if (item.version_status === "superseded") throw new CellWriteError(READ_AGAIN);
  const original = fs.readFileSync(item.storage_reference);
  // D-451: the cells were read from one exact file. A slot names that file's checksum; the stored
  // bytes and the package row must both still be it.
  const bytesNow = crypto.createHash("sha256").update(original).digest("hex");
  if (item.checksum && item.checksum !== bytesNow) throw new CellWriteError(READ_AGAIN);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(item.storage_reference);
  const slotted = rows.filter((r) => r.requirement.answer_slot);
  if (slotted.some((r) => r.requirement.answer_slot!.checksum && r.requirement.answer_slot!.checksum !== bytesNow)) throw new CellWriteError(READ_AGAIN);
  // Slots set before checksums were kept: the layout and each row's words must still match.
  const older = slotted.filter((r) => !r.requirement.answer_slot!.checksum).map((r) => r.requirement);
  if (older.length && !slotsStillFit(workbook, older)) throw new CellWriteError(READ_AGAIN);

  const written: FilledCell[] = [];
  const unslotted: UnslottedAnswer[] = [];
  const writes: CellWrite[] = [];
  // The answer versions this file carries, so "Start from last time" reuses what went out.
  const answersWritten: string[] = [];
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
    const sheet = slot ? workbook.getWorksheet(slot.sheet) : undefined;
    if (!slot || !sheet) {
      unslotted.push({
        requirement_id: requirement.requirement_id,
        source_label: requirement.source_label,
        requirement_text: rowsAsWords(requirement.requirement_text),
        reason: slot ? `The workbook has no sheet named "${slot.sheet}".` : "This requirement has no answer slot, so it belongs in the Word document.",
      });
      continue;
    }

    // D-060: the buyer's cell gets the words: no bold or italic marks, no citation markers.
    const shipped = textForMode(plainText(answer.response_text), "s");
    writes.push({ sheet: slot.sheet, cell: slot.cell, text: shipped });
    answersWritten.push(answer.response_item_id);
    written.push({
      requirement_id: requirement.requirement_id,
      source_label: requirement.source_label,
      sheet: slot.sheet,
      cell: slot.cell,
      characters: shipped.length,
      read_back: "",
    });

    if (requirement.response_type !== "yes_no") continue;
    if (!yesNoColumn.has(slot.sheet)) yesNoColumn.set(slot.sheet, sheetLayout(sheet)?.yes_no_column ?? null);
    const column = yesNoColumn.get(slot.sheet);
    const short = shortAnswer(shipped);
    if (!column || !short) continue;
    const row = sheet.getCell(slot.cell).row;
    const shortCell = `${columnLetter(column)}${row}`;
    writes.push({ sheet: slot.sheet, cell: shortCell, text: short });
    written.push({
      requirement_id: requirement.requirement_id,
      source_label: requirement.source_label,
      sheet: slot.sheet,
      cell: shortCell,
      characters: short.length,
      read_back: "",
    });
  }

  // BR-007: the original filename survives into the export's name.
  const file = path.join(exportDir(rfp_id), `${stamp()}-${original_filename}`);
  fs.writeFileSync(file, await writeCells(original, writes));

  // Read back from the saved file, not from the workbook still in memory.
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.readFile(file);
  for (const w of written) w.read_back = cellText(saved.getWorksheet(w.sheet)!.getCell(w.cell));

  recordEvent(db, {
    rfp_id,
    event_type: "export.xlsx_filled",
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
    },
  });

  return { path: file, original_filename, written, unslotted };
}

/** The short answer is taken from the text, never invented. No leading yes or no means no short answer. */
function shortAnswer(response_text: string): string | null {
  const match = /^\s*(yes|no)\b/i.exec(response_text);
  return match ? match[1][0].toUpperCase() + match[1].slice(1).toLowerCase() : null;
}

/**
 * D-451. For slots kept before checksums were: each slot's sheet must still head its question and
 * answer columns where the read found them, and the words in the slot's row must still be the
 * requirement's own. Anything else means the file moved under the slots.
 */
function slotsStillFit(workbook: ExcelJS.Workbook, rows: Array<{ requirement_text: string; answer_slot: { sheet: string; cell: string } | null }>): boolean {
  const layouts = new Map<string, QuestionnaireLayout | null>();
  for (const r of rows) {
    const slot = r.answer_slot!;
    const sheet = workbook.getWorksheet(slot.sheet);
    if (!sheet) return false;
    if (!layouts.has(slot.sheet)) layouts.set(slot.sheet, sheetLayout(sheet));
    const layout = layouts.get(slot.sheet);
    const cell = sheet.getCell(slot.cell);
    if (!layout || layout.answer_column !== Number(cell.col) || !layout.question_rows.includes(Number(cell.row))) return false;
    const asked = sameWords(cellText(sheet.getRow(Number(cell.row)).getCell(layout.question_column)));
    const stored = sameWords(rowsAsWords(r.requirement_text));
    if (!asked || !(stored.startsWith(asked) || asked.startsWith(stored) || stored.includes(asked))) return false;
  }
  return true;
}

const sameWords = (text: string) => text.normalize("NFKC").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
