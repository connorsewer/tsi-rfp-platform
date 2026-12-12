import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { SHEET_MARK_ACTIONS } from "./sheet-mark-actions";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { listMarkWords, markColumns, questionnaireLayoutForFile, sheetLayout } from "@/lib/ingest/text/xlsx";
import { COMPLIANCE_LIST, complianceListWorkbook } from "@/lib/ingest/__fixtures__/compliance-list";
import { answerDetail } from "@/lib/write/answers";
import { njngLikeWorkbook } from "./__fixtures__/njng-like";
import { REQUIREMENT_TABS, requirementTabsWorkbook } from "@/lib/ingest/__fixtures__/requirement-tabs";
import { markChoices } from "./sheet-mark-words";
import { readView, VIEWS } from "@/lib/ask/views";
import { exportPage } from "./export-page";
import { exportDir } from "./paths";
import { markGaps, markWrites, setSheetCost, setSheetMark } from "./sheet-marks";
import { fillQuestionnaire, MARK_READ_AGAIN } from "./xlsx-fill";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { decomposeRequirements } from "@/lib/extract/requirements";
import { editRequirement } from "@/lib/extract/edit";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil", role: "writer", via: "button", correlation_id: "c-1" };
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** The made-up NJNG-like workbook on disk, with rows read from it: Business 4, 5 and 7, and Technical 3. */
async function seed(opts: { approved?: boolean } = {}) {
  const bytes = await njngLikeWorkbook();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-"));
  dirs.push(dir);
  const file = path.join(dir, "Appendix 1.xlsx");
  fs.writeFileSync(file, bytes);
  const checksum = sha(bytes);
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Marks test", issuer_name: "Sample Utility", lifecycle_state: "drafting", support_tier: "white_glove" }).returning().get();
  dirs.push(exportDir(rfp.rfp_id));
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Appendix 1.xlsx", normalized_display_name: "Appendix 1", document_type: "questionnaire", captured_by: "test", storage_reference: file, checksum })
    .returning()
    .get();
  const rows: Record<string, string> = {};
  const add = (label: string, sheet: string, row: number, cols: { answer: string; partial: string; fully: string; no: string; cost?: string }, i: number) => {
    const r = db
      .insert(requirements)
      .values({
        rfp_id: rfp.rfp_id,
        ordinal: i,
        category: "general",
        requirement_text: `Requirement ${label}`,
        normalized_requirement: `requirement ${label}`,
        source_label: label,
        answer_slot: {
          sheet,
          cell: `${cols.answer}${row}`,
          checksum,
          marks: { partial: `${cols.partial}${row}`, fully: `${cols.fully}${row}`, no: `${cols.no}${row}`, ...(cols.cost ? { cost: `${cols.cost}${row}`, cost_label: "ADDITIONAL COST" } : {}) },
        },
      })
      .returning()
      .get();
    rows[label] = r.requirement_id;
    if (opts.approved) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: `Answer for ${label}.`, status: "approved" }).run();
  };
  const business = { answer: "G", partial: "D", fully: "E", no: "F" };
  add("B-1", "Business Requirements", 4, business, 0);
  add("B-2", "Business Requirements", 5, business, 1);
  add("B-3", "Business Requirements", 7, business, 2);
  add("T-1", "Technical Requirements", 3, { answer: "I", partial: "E", fully: "F", no: "G", cost: "H" }, 3);
  return { db, rfp, item, rows };
}

async function cellsOf(file: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return (sheet: string, cell: string) => {
    const v = wb.getWorksheet(sheet)!.getCell(cell).value;
    return v === null || v === undefined ? "" : typeof v === "object" && "richText" in v ? v.richText.map((t) => t.text).join("") : String(v);
  };
}

describe("the buyer's X columns, as the reader finds them (D-451)", () => {
  it("finds YES (PARTIAL), YES (FULLY) and NO, and ADDITIONAL COST in the buyer's words", () => {
    expect(markColumns(["Item", "Area", "Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "COMMENTS / EVIDENCE"])).toEqual({ partial: "D", fully: "E", no: "F" });
    expect(markColumns(["Item", "Area", "Requirement", "Detailed Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "ADDITIONAL COST", "COMMENTS / EVIDENCE"])).toEqual({ partial: "E", fully: "F", no: "G", cost: "H", cost_label: "ADDITIONAL COST" });
  });

  it("finds none unless all three are there, each once", () => {
    expect(markColumns(["Requirement", "YES (FULLY)", "NO", "Comments"])).toBeNull();
    expect(markColumns(["Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "NO", "Comments"])).toBeNull();
    // A Yes/No answer column is not the buyer's X columns.
    expect(markColumns(["Requirement", "Proponent Response (Yes/No)", "Substantiation"])).toBeNull();
    // "No." heads an item number column, never the NO mark column.
    expect(markColumns(["No.", "Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "ADDITIONAL COST"])).toEqual({ partial: "C", fully: "D", no: "E", cost: "F", cost_label: "ADDITIONAL COST" });
  });

  it("reads them from the made-up NJNG workbook's two sheets", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await njngLikeWorkbook()) as unknown as ArrayBuffer);
    expect(sheetLayout(wb.getWorksheet("Business Requirements")!)?.mark_columns).toEqual({ partial: "D", fully: "E", no: "F" });
    expect(sheetLayout(wb.getWorksheet("Technical Requirements")!)?.mark_columns).toEqual({ partial: "E", fully: "F", no: "G", cost: "H", cost_label: "ADDITIONAL COST" });
  });
});

describe("a person's mark, and the X in the filled file (D-451)", () => {
  it("writes exactly one X per marked row, X in cost only when Yes, nothing on an unmarked row, and an X even with no approved answer", async () => {
    const { db, rfp, item, rows } = await seed();
    expect(setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: "fully" }).ok).toBe(true);
    expect(setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["T-1"], mark: "no" }).ok).toBe(true);
    expect(setSheetCost(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["T-1"], cost: true }).ok).toBe(true);
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    const at = await cellsOf(fill.path);
    expect(["D4", "E4", "F4"].map((c) => at("Business Requirements", c))).toEqual(["", "X", ""]);
    expect(["E3", "F3", "G3", "H3"].map((c) => at("Technical Requirements", c))).toEqual(["", "", "X", "X"]);
    // B-3 (row 7) has no mark: its X cells stay as the buyer sent them.
    expect(["D7", "E7", "F7"].map((c) => at("Business Requirements", c))).toEqual(["", "", ""]);
    expect(fill.written.map((w) => `${w.sheet}!${w.cell}`).sort()).toEqual(["Business Requirements!E4", "Technical Requirements!G3", "Technical Requirements!H3"]);
  });

  it("takes out an X the buyer's file had in another column, and keeps the cell's own format, never a wrapping one", async () => {
    const { db, rfp, item, rows } = await seed();
    // The buyer's template came with an X in B-2's NO column.
    const zip = await JSZip.loadAsync(fs.readFileSync(item.storage_reference));
    const sheet = (await zip.file("xl/worksheets/sheet1.xml")!.async("string")).replace('<c r="F5" s="1"/>', '<c r="F5" s="1" t="inlineStr"><is><t>X</t></is></c>');
    zip.file("xl/worksheets/sheet1.xml", sheet);
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    fs.writeFileSync(item.storage_reference, bytes);
    db.update(package_items).set({ checksum: sha(bytes) }).where(eq(package_items.package_item_id, item.package_item_id)).run();
    for (const id of Object.values(rows)) {
      const r = db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;
      db.update(requirements).set({ answer_slot: { ...r.answer_slot!, checksum: sha(bytes) } }).where(eq(requirements.requirement_id, id)).run();
    }
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-2"], mark: "partial" });
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    const at = await cellsOf(fill.path);
    expect(["D5", "E5", "F5"].map((c) => at("Business Requirements", c))).toEqual(["X", "", ""]);
    const xml = await (await JSZip.loadAsync(fs.readFileSync(fill.path))).file("xl/worksheets/sheet1.xml")!.async("string");
    expect(xml).toContain('<c r="D5" s="1" t="inlineStr"><is><t xml:space="preserve">X</t></is></c>');
    expect(xml).toContain('<c r="F5" s="1"/>');
  });

  it("writes no X on a row read from another copy of the file", async () => {
    const { db, rfp, item, rows } = await seed();
    const r = db.select().from(requirements).where(eq(requirements.requirement_id, rows["B-1"])).get()!;
    db.update(requirements).set({ answer_slot: { ...r.answer_slot!, checksum: "0".repeat(64) } }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: "fully" });
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(fill.written).toEqual([]);
    // The person is told the mark is not in the file, once for the row.
    expect(fill.unslotted.filter((u) => u.requirement_id === rows["B-1"]).map((u) => u.reason)).toEqual([MARK_READ_AGAIN]);
  });

  it("writes no X for a row a person removed or joined away, and does not count it", async () => {
    const { db, rfp, item, rows } = await seed();
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: "fully" });
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-2"], mark: "no" });
    db.update(requirements).set({ status: "not_applicable", kind: "boilerplate" }).where(eq(requirements.requirement_id, rows["B-2"])).run();
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(fill.written.map((w) => w.cell)).toEqual(["E4"]);
    expect(exportPage(db, rfp.rfp_id)!.marks.unmarked).toBe(2);
  });

  it("keeps a marked row when the file is read again", async () => {
    const { db, rfp, rows } = await seed();
    expect(touchedRequirementIds(db, rfp.rfp_id).has(rows["B-2"])).toBe(false);
    setSheetCost(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["T-1"], cost: true });
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-2"], mark: "no" });
    const kept = touchedRequirementIds(db, rfp.rfp_id);
    expect([kept.has(rows["B-2"]), kept.has(rows["T-1"]), kept.has(rows["B-3"])]).toEqual([true, true, false]);
  });

  it("an empty Additional cost writes nothing; No empties the cell", () => {
    const slot = { sheet: "Technical Requirements", cell: "I3", marks: { partial: "E3", fully: "F3", no: "G3", cost: "H3", cost_label: "ADDITIONAL COST" } };
    expect(markWrites({ answer_slot: slot, sheet_mark: "fully", sheet_cost: null, status: "confirmed" })).toEqual([
      { cell: "E3", text: "" },
      { cell: "F3", text: "X" },
      { cell: "G3", text: "" },
    ]);
    expect(markWrites({ answer_slot: slot, sheet_mark: null, sheet_cost: false, status: "confirmed" })).toEqual([{ cell: "H3", text: "" }]);
    expect(markWrites({ answer_slot: { sheet: "Technical Requirements", cell: "I3" }, sheet_mark: "fully", sheet_cost: true, status: "confirmed" })).toEqual([]);
  });
});

describe("who sets a mark (D-451)", () => {
  it("records each choice with its person and time, refuses a row with no mark columns, and refuses a mark that is not one of the three", async () => {
    const { db, rfp, rows } = await seed();
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: "fully" });
    const r = db.select().from(requirements).where(eq(requirements.requirement_id, rows["B-1"])).get()!;
    expect([r.sheet_mark, r.sheet_mark_by, !!r.sheet_mark_at]).toEqual(["fully", "neil", true]);
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.sheet_mark_set")).get()!;
    expect([e.previous_state, e.new_state]).toEqual([null, "fully"]);

    const plain = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 9, category: "general", requirement_text: "No marks here.", normalized_requirement: "no marks here", source_label: "W-1", answer_slot: { sheet: "Business Requirements", cell: "G9" } }).returning().get();
    expect(setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: plain.requirement_id, mark: "fully" })).toEqual({ ok: false, message: "W-1 has no mark columns in the buyer's spreadsheet." });

    // Exactly one, by the act's input: two marks, or a word that is not a mark, never reach the row.
    expect(SHEET_MARK_ACTIONS.sheet_mark.input.safeParse({ rfp_id: rfp.rfp_id, requirement_id: rows["B-2"], mark: "fully,no" }).success).toBe(false);
    expect(SHEET_MARK_ACTIONS.sheet_mark.input.safeParse({ rfp_id: rfp.rfp_id, requirement_id: rows["B-2"], mark: ["fully", "no"] }).success).toBe(false);
  });

  it("gives Ask a card for a mark and no way to take one off or answer cost", async () => {
    const { rfp, rows } = await seed();
    const { definitions } = await import("@/lib/actions/registry");
    const acts = new Map(definitions().map((d) => [d.name, d]));
    expect(acts.get("sheet_mark")?.class).toBe("confirm");
    expect(acts.get("sheet_mark_clear")?.class).toBe("line");
    expect(acts.get("sheet_cost")?.class).toBe("line");
    // A card's mark is only ever the one named: the input has no null, so no card can clear.
    expect(SHEET_MARK_ACTIONS.sheet_mark.input.safeParse({ rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: null }).success).toBe(false);
  });
});

describe("Export's check list and Draft's row (D-451)", () => {
  it("counts rows with no mark, and marked rows whose additional cost nobody answered", async () => {
    const { db, rfp, rows } = await seed();
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["B-1"], mark: "fully" });
    setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["T-1"], mark: "partial" });
    expect(exportPage(db, rfp.rfp_id)!.marks).toEqual({ unmarked: 2, no_cost: 1, suggested: 0, to_suggest: 0 });
    setSheetCost(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: rows["T-1"], cost: false });
    expect(markGaps(db.select().from(requirements).all())).toEqual({ unmarked: 2, no_cost: 0 });
  });

  it("offers no mark on a question from a sheet without the X columns, and never opens the file to show one", async () => {
    const { db, rfp, item, rows } = await seed();
    const plain = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 9, category: "general", requirement_text: "No marks here.", normalized_requirement: "no marks here", source_label: "W-1", answer_slot: { sheet: "Business Requirements", cell: "G9" } }).returning().get();
    // The file is gone: Draft still shows the marks, from what the reader stored.
    fs.rmSync(item.storage_reference);
    expect(answerDetail(db, rfp.rfp_id, plain.requirement_id)!.requirement.sheet_marks).toBeNull();
    expect(answerDetail(db, rfp.rfp_id, rows["T-1"])!.requirement.sheet_marks).toEqual({
      mark: null,
      mark_by: null,
      mark_at: null,
      cost: null,
      cost_by: null,
      cost_at: null,
      cost_label: "ADDITIONAL COST",
      choices: [
        { value: "partial", label: "Yes, partly" },
        { value: "fully", label: "Yes, fully" },
        { value: "no", label: "No" },
      ],
      suggested: null,
    });
    expect(answerDetail(db, rfp.rfp_id, rows["B-1"])!.requirement.sheet_marks?.cost_label).toBeNull();
  });
});

describe("a sheet with two marks, Meets and Does Not Meet (D-562)", () => {
  const MEETS = { fully: "D4", no: "C4", words: { fully: "Meets Qualification", no: "Does Not Meet Qualification" } };

  it("finds the two columns in the buyer's words, on the criteria tab and on tabs whose question header names a section", async () => {
    expect(markColumns(["Item No.", "Business Criteria", "Does Not Meet Qualification", "Meets Qualification", "Comment"])).toEqual({ fully: "D", no: "C", words: { fully: "Meets Qualification", no: "Does Not Meet Qualification" } });
    // Two Meets columns, or a Meets column alone, are not a pair.
    expect(markColumns(["Requirement", "Meets Requirement", "Meets Requirement", "Does Not Meet Requirement"])).toBeNull();
    expect(markColumns(["Requirement", "Meets Requirement", "Comment"])).toBeNull();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await requirementTabsWorkbook()) as unknown as ArrayBuffer);
    expect(sheetLayout(wb.getWorksheet(REQUIREMENT_TABS.criteria)!)?.mark_columns).toMatchObject({ fully: "D", no: "C" });
    expect(sheetLayout(wb.getWorksheet(REQUIREMENT_TABS.implementation)!)?.mark_columns).toEqual({ fully: "E", no: "D", words: { fully: "Meets Requirement", no: "Does Not Meet Requirement" } });
  });

  it("offers the two marks in the buyer's column order and words", () => {
    expect(markChoices(MEETS)).toEqual([
      { value: "no", label: "Does Not Meet Qualification" },
      { value: "fully", label: "Meets Qualification" },
    ]);
  });

  it("writes the X in Meets, refuses Yes, partly, and leaves every other cell as the buyer sent it", async () => {
    const bytes = await requirementTabsWorkbook();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-tabs-"));
    dirs.push(dir);
    const file = path.join(dir, "Requirement Tabs.xlsx");
    fs.writeFileSync(file, bytes);
    const checksum = sha(bytes);
    const db: Db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Two marks", issuer_name: "Sample Buyer", lifecycle_state: "drafting", support_tier: "white_glove" }).returning().get();
    dirs.push(exportDir(rfp.rfp_id));
    const item = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Requirement Tabs.xlsx", normalized_display_name: "Requirement Tabs", document_type: "questionnaire", captured_by: "test", storage_reference: file, checksum }).returning().get();
    const r = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: 0, category: "general", requirement_text: "Tell us who owns your company.", normalized_requirement: "tell us who owns your company.", source_label: "1.0", answer_slot: { sheet: REQUIREMENT_TABS.criteria, cell: "E4", checksum, marks: MEETS } })
      .returning()
      .get();
    expect(setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, mark: "partial" })).toEqual({ ok: false, message: "The buyer's spreadsheet has no Yes, partly column for 1.0." });
    expect(SHEET_MARK_ACTIONS.sheet_mark.preview!({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, mark: "partial" }, { db } as never)).toMatchObject({ code: "invalid_input" });
    expect(setSheetMark(db, NEIL, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, mark: "fully" })).toEqual({ ok: true, message: "1.0 is marked Meets Qualification in the buyer's spreadsheet." });
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    const at = await cellsOf(fill.path);
    expect(["C4", "D4", "E4"].map((c) => at(REQUIREMENT_TABS.criteria, c))).toEqual(["", "X", ""]);
    expect(fill.written.map((w) => `${w.sheet}!${w.cell}`)).toEqual([`${REQUIREMENT_TABS.criteria}!D4`]);
    // Ask reads the two marks under the buyer's headers, so it never offers Yes, partly here.
    const read = await readView(db, NEIL, `/rfps/${rfp.rfp_id}/drafting?requirement=${r.requirement_id}`, VIEWS);
    const said = JSON.stringify(read);
    expect(said).toContain('"spreadsheet_mark":{"mark":"fully","choices":[{"mark":"no","column":');
    expect(said).toContain("Meets Qualification");
  });
});

describe("a mark in one cell, chosen from the buyer's dropdown list (D-593)", () => {
  const WRITER: Principal = { person_id: "p-writer", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "c-2" };
  const ONE = { fully: "C7", partial: "C7", no: "C7", one_cell: true as const, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } };

  it("reads a column whose list holds the marks as the row's mark, in the buyer's words, and never as a Yes or No column", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-list-")), "Vendor Questions.xlsx");
    dirs.push(path.dirname(file));
    fs.writeFileSync(file, await complianceListWorkbook());
    const layouts = await questionnaireLayoutForFile(file);
    for (const name of [COMPLIANCE_LIST.answers, COMPLIANCE_LIST.services]) {
      const l = layouts.find((x) => x.sheet === name)!;
      expect([l.header_row, l.question_column_letter, l.answer_column_letter, l.yes_no_column]).toEqual([5, "B", "D", null]);
      expect(l.mark_columns).toEqual({ fully: "C", partial: "C", no: "C", one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } });
      expect(l.field_columns).toEqual([]);
    }
  });

  it("finds no mark in a list that is not the marks", () => {
    expect(listMarkWords(["Fully Compliant", "Partially Compliant", "Non-Compliant"])).toEqual({ fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" });
    // A plain Yes and No list stays the short Yes or No column.
    expect(listMarkWords(["Yes", "No"])).toBeNull();
    expect(listMarkWords(["Yes", "No", "Partial"])).toBeNull();
    expect(listMarkWords(["Meets", "Does Not Meet"])).toEqual({ fully: "Meets", no: "Does Not Meet" });
    // A word Signet cannot name as a mark, two words for one mark, or no "no" mark: not marks.
    expect(listMarkWords(["Fully Compliant", "Non-Compliant", "Not Applicable"])).toBeNull();
    expect(listMarkWords(["Compliant", "Fully Compliant", "Non-Compliant"])).toBeNull();
    expect(listMarkWords(["Fully Compliant", "Partially Compliant"])).toBeNull();
    expect(listMarkWords(["Monthly", "Quarterly", "Yearly"])).toBeNull();
  });

  it("stores the one-cell mark on each question's slot when the file is read", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Example list", issuer_name: "Example", lifecycle_state: "drafting", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-read-")), "Vendor Questions.xlsx");
    dirs.push(path.dirname(file));
    fs.writeFileSync(file, await complianceListWorkbook());
    const checksum = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    db.insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Vendor Questions.xlsx", normalized_display_name: "Vendor Questions.xlsx", captured_by: "test", storage_reference: file, checksum, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire" })
      .run();
    await decomposeRequirements(db, createExtractStubGateway(), rfp.rfp_id, "c-read");
    const slots = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().filter((r) => r.answer_slot?.sheet === COMPLIANCE_LIST.answers).map((r) => r.answer_slot!);
    expect(slots.map((s) => s.cell)).toEqual(expect.arrayContaining(["D7", "D8", "D9"]));
    for (const s of slots) {
      const row = s.cell.slice(1);
      expect(s.marks).toEqual({ fully: `C${row}`, partial: `C${row}`, no: `C${row}`, one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } });
    }
  });

  it("gives a cell a person set its row's marks on a read of the file again, keeps the cell theirs, and fills the mark", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Example list", issuer_name: "Example", lifecycle_state: "drafting", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-hand-")), "Vendor Questions.xlsx");
    dirs.push(path.dirname(file));
    const bytes = await complianceListWorkbook();
    fs.writeFileSync(file, bytes);
    dirs.push(exportDir(rfp.rfp_id));
    const item = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Vendor Questions.xlsx", normalized_display_name: "Vendor Questions.xlsx", captured_by: "test", storage_reference: file, checksum: sha(bytes), mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire" })
      .returning()
      .get();
    await decomposeRequirements(db, createExtractStubGateway(), rfp.rfp_id, "c-read");
    const rowAt = (cell: string) => db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).all().find((r) => r.answer_slot?.sheet === COMPLIANCE_LIST.answers && r.answer_slot.cell === cell)!;
    // As a person left them on Edit before the list was read as marks: the same cell, and another in a column that is not the answer's.
    const same = rowAt("D8");
    const elsewhere = rowAt("D9");
    for (const [r, cell] of [[same, "D8"], [elsewhere, "B9"]] as const) {
      expect(editRequirement(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, actor_id: "former.writer", text: r.requirement_text, label: r.source_label, mandatory_level: r.mandatory_level, kind: r.kind, answer_sheet: COMPLIANCE_LIST.answers, answer_cell: cell }).ok).toBe(true);
    }
    const slotOf = (id: string) => db.select({ s: requirements.answer_slot }).from(requirements).where(eq(requirements.requirement_id, id)).get()!.s;
    expect(slotOf(same.requirement_id)).toEqual({ sheet: COMPLIANCE_LIST.answers, cell: "D8" });

    await decomposeRequirements(db, createExtractStubGateway(), rfp.rfp_id, "c-again");
    // The marks were read from these exact bytes, so the slot carries this read's checksum, as a read cell does.
    expect(slotOf(same.requirement_id)).toEqual({ sheet: COMPLIANCE_LIST.answers, cell: "D8", checksum: sha(bytes), marks: { fully: "C8", partial: "C8", no: "C8", one_cell: true, words: { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" } } });
    // A cell outside the answer column stays as the person chose it, with no marks.
    expect(slotOf(elsewhere.requirement_id)).toEqual({ sheet: COMPLIANCE_LIST.answers, cell: "B9" });

    // The person's mark goes in the final file and in a working copy, so a mark chosen in Excel can come back.
    expect(setSheetMark(db, { ...WRITER, actor_id: "former.writer" }, { rfp_id: rfp.rfp_id, requirement_id: same.requirement_id, mark: "fully" }).ok).toBe(true);
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: same.requirement_id, response_text: "We accept the terms.", status: "approved" }).run();
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    expect(fill.unslotted.map((u) => u.reason)).not.toContain(MARK_READ_AGAIN);
    expect((await cellsOf(fill.path))(COMPLIANCE_LIST.answers, "C8")).toBe("Fully Compliant");
    await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "former.writer", { mode: "working" });
    const copy = db.select().from(workflow_events).where(eq(workflow_events.event_type, "export.xlsx_working_copy")).get()!;
    expect((copy.metadata as { working_marks: Array<{ requirement_id: string; cells: string[] }> }).working_marks).toContainEqual(expect.objectContaining({ requirement_id: same.requirement_id, cells: ["C8"] }));
  });

  it("offers the marks in the buyer's list order and words", () => {
    expect(markChoices(ONE)).toEqual([
      { value: "fully", label: "Fully Compliant" },
      { value: "partial", label: "Partially Compliant" },
      { value: "no", label: "Non-Compliant" },
    ]);
  });

  it("writes the buyer's word in the one cell, keeps the dropdown, and leaves every other cell as the buyer sent it", async () => {
    const bytes = await complianceListWorkbook();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sheet-marks-list-fill-"));
    dirs.push(dir);
    const file = path.join(dir, "Vendor Questions.xlsx");
    fs.writeFileSync(file, bytes);
    const checksum = sha(bytes);
    const db: Db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "One cell", issuer_name: "Sample Health", lifecycle_state: "drafting", support_tier: "white_glove" }).returning().get();
    dirs.push(exportDir(rfp.rfp_id));
    const item = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Vendor Questions.xlsx", normalized_display_name: "Vendor Questions", document_type: "questionnaire", captured_by: "test", storage_reference: file, checksum }).returning().get();
    const r = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: 0, category: "general", response_type: "yes_no", requirement_text: "Confirm that you have read the terms of this request.", normalized_requirement: "confirm that you have read the terms of this request.", source_label: "0.01", answer_slot: { sheet: COMPLIANCE_LIST.answers, cell: "D7", checksum, marks: ONE } })
      .returning()
      .get();
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: "Yes, we have read the terms.", status: "approved" }).run();
    expect(setSheetMark(db, WRITER, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, mark: "partial" })).toEqual({ ok: true, message: "0.01 is marked Partially Compliant in the buyer's spreadsheet." });
    expect(SHEET_MARK_ACTIONS.sheet_mark.preview!({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, mark: "fully" }, { db } as never)).toMatchObject({ says: expect.stringContaining('says "Fully Compliant" in that cell') });
    const fill = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id);
    const at = await cellsOf(fill.path);
    // The Yes from the answer never lands on the mark's cell: the cell holds the buyer's word.
    expect(["C7", "D7", "C8"].map((c) => at(COMPLIANCE_LIST.answers, c))).toEqual(["Partially Compliant", "Yes, we have read the terms.", ""]);
    expect(fill.written.map((w) => `${w.cell}:${w.read_back}`)).toEqual(["D7:Yes, we have read the terms.", "C7:Partially Compliant"]);
    const out = new ExcelJS.Workbook();
    await out.xlsx.readFile(fill.path);
    expect(out.getWorksheet(COMPLIANCE_LIST.answers)!.getCell("C7").dataValidation).toMatchObject({ type: "list", formulae: [`"${COMPLIANCE_LIST.words.join(",")}"`] });
    // Ask reads the marks under the buyer's words.
    const said = JSON.stringify(await readView(db, WRITER, `/rfps/${rfp.rfp_id}/drafting?requirement=${r.requirement_id}`, VIEWS));
    expect(said).toContain('"spreadsheet_mark":{"mark":"partial","choices":[{"mark":"fully","column":');
    expect(said).toContain("Partially Compliant");
  });
});
