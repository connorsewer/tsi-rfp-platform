import path from "node:path";
import ExcelJS from "exceljs";
import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirements } from "@/lib/domain/schema";
import { cellText, columnLetter, sheetLayout } from "@/lib/ingest/text/xlsx";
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
 * is never opened for writing (BR-007).
 */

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
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(item.storage_reference);

  const written: FilledCell[] = [];
  const unslotted: UnslottedAnswer[] = [];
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
    writeValue(sheet.getCell(slot.cell), shipped);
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
    writeValue(sheet.getCell(shortCell), short);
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
  await workbook.xlsx.writeFile(file);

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

/**
 * A value, never a formula, and the cell keeps the style the client gave it.
 * `cell.style` is replaced wholesale because exceljs merges nothing on assignment.
 */
function writeValue(cell: ExcelJS.Cell, value: string): void {
  const style = cell.style;
  cell.value = value;
  cell.style = { ...style, alignment: { ...(style.alignment ?? {}), wrapText: true } };
}

/** The short answer is taken from the text, never invented. No leading yes or no means no short answer. */
function shortAnswer(response_text: string): string | null {
  const match = /^\s*(yes|no)\b/i.exec(response_text);
  return match ? match[1][0].toUpperCase() + match[1].slice(1).toLowerCase() : null;
}
