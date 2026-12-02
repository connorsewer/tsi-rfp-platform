import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_imports, package_items, proposed_changes, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { xlsxReader } from "@/lib/ingest/passages/office";
import { sheetForm } from "@/lib/ingest/text/xlsx-form";
import { sheetLayout } from "@/lib/ingest/text/xlsx";
import { exportDir } from "@/lib/export/paths";
import { fillQuestionnaire } from "@/lib/export/xlsx-fill";
import { importExcelCopy } from "@/lib/export/excel-back";
import { answerSlotFor } from "./answer-slot";
import { decomposeRequirements } from "./requirements";
import { createExtractStubGateway } from "./stub-gateway";

/**
 * D-592 on a health system's workbook: a vendor profile table with two label and answer pairs on each
 * row, on a sheet with no questionnaire header, beside a questionnaire sheet. The reader made one question of
 * each row and gave it the other sheet's cell in the same row, so the writer's answers came back "typed outside the answers".
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsi-vendor-form-"));
const madeDirs: string[] = [];
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const d of madeDirs) fs.rmSync(d, { recursive: true, force: true });
});

const INFO = "Vendor Info & Instructions";
const QA = "Vendor Questions & Answers";
const FILL = "[Vendor to Fill]";
const PROFILE = [
  ["Vendor Legal Company Name", "Corporate Headquarters Location"],
  ["Primary Contact Person & Title", "Proposed Delivery Location(s) (City/Country)"],
  ["Contact Email & Phone Number", "Total Number of Employees Globally"],
  ["Submission Date", "Authorized Signatory & Title"],
];

async function vendorWorkbook(file: string) {
  const book = new ExcelJS.Workbook();
  const info = book.addWorksheet(INFO);
  info.getCell("A2").value = "REQUEST FOR PROPOSAL (RFP) - OUTSOURCING SERVICES";
  info.getCell("A5").value = "RFP SUBMISSION INSTRUCTIONS";
  info.getCell("A6").value = "Please complete all sections of this workbook to be considered for evaluation:";
  info.getCell("A7").value = "1. Vendor Profile (Below): Complete all corporate and contact details in the table below.";
  info.getCell("A10").value = "VENDOR QUALIFICATION PROFILE";
  info.getRow(11).values = ["Company Information", "Vendor Input", "Operational & Contact Details", "Vendor Input"];
  PROFILE.forEach(([a, c], i) => (info.getRow(12 + i).values = [a, FILL, c, FILL]));
  const qa = book.addWorksheet(QA);
  qa.getCell("A1").value = "TECHNICAL & OPERATIONAL REQUIREMENTS - EVALUATION SCORECARD";
  qa.getRow(9).values = ["ID", "Requirement Description", "Compliance Code", "Vendor Comments / Narrative Response"];
  for (let i = 0; i < 10; i++) qa.getRow(10 + i).values = [`0.${String(i + 1).padStart(2, "0")}`, `Please describe scorecard item number ${i + 1} in full.`, "", ""];
  await book.xlsx.writeFile(file);
}

const sheetOf = async (file: string, name: string) => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  return book.getWorksheet(name)!;
};

describe("a form table with labels side by side (D-592)", () => {
  it("is one pair per label, its answer cell beside it", async () => {
    const file = path.join(tmp, "form.xlsx");
    await vendorWorkbook(file);
    const pairs = sheetForm(await sheetOf(file, INFO));
    expect(pairs.map((p) => `${p.label}=${String.fromCharCode(64 + p.value_col)}${p.row}`)).toEqual([
      "Vendor Legal Company Name=B12",
      "Corporate Headquarters Location=D12",
      "Primary Contact Person & Title=B13",
      "Proposed Delivery Location(s) (City/Country)=D13",
      "Contact Email & Phone Number=B14",
      "Total Number of Employees Globally=D14",
      "Submission Date=B15",
      "Authorized Signatory & Title=D15",
    ]);
    // A questionnaire's rows are not a form: their answer column is the layout's.
    expect(sheetForm(await sheetOf(file, QA))).toEqual([]);
    expect(sheetLayout(await sheetOf(file, QA))?.answer_column_letter).toBe("D");
  });

  it("reads one passage per label, and nothing else on the sheet changes", async () => {
    const file = path.join(tmp, "read.xlsx");
    await vendorWorkbook(file);
    const read = await xlsxReader().read(file);
    const row12 = read.passages.filter((p) => p.locator.startsWith(`${INFO} row 12`));
    expect(row12.map((p) => [p.text, p.locator])).toEqual([
      [`Vendor Legal Company Name\t${FILL}`, `${INFO} row 12, columns A and B`],
      [`Corporate Headquarters Location\t${FILL}`, `${INFO} row 12, columns C and D`],
    ]);
    expect(read.passages.find((p) => p.locator === `${INFO} row 11`)?.text).toBe("Company Information\tVendor Input\tOperational & Contact Details\tVendor Input");
    // Every word the sheet holds is still in a passage.
    expect(read.passages.reduce((n, p) => n + p.chars, 0)).toBe(read.source_chars);
  });

  it("never gives a row the cell of another sheet's row with the same number", () => {
    const layout = { sheet: QA, answer_column_letter: "D", question_rows: [12], mark_columns: null, field_columns: [], answer_label: null } as unknown as Parameters<typeof answerSlotFor>[2]["layouts"][number];
    const sheets = { layouts: [layout], forms: [] };
    expect(answerSlotFor([{ locator: `${INFO} row 12`, anchor: [{ sheet: INFO, row: 12, cols: [1, 2, 3, 4] }] }], null, sheets, null)).toBeNull();
    expect(answerSlotFor([{ locator: `${INFO} row 12` }], null, sheets, null)).toBeNull();
    expect(answerSlotFor([{ locator: `${QA} row 12` }], null, sheets, null)).toEqual({ sheet: QA, cell: "D12" });
    // One label on a questionnaire's row: the layout's answer column, not the placeholder beside the label.
    const marked = { layouts: [layout], forms: [{ sheet: QA, row: 12, label_col: 2, value_col: 3, label: "Describe it." }] };
    expect(answerSlotFor([{ locator: `${QA} row 12`, anchor: [{ sheet: QA, row: 12, cols: [2, 3] }] }], null, marked, null)).toEqual({ sheet: QA, cell: "D12" });
    // A bare "row 12" names no sheet: the workbook's one layout reads it, as before.
    expect(answerSlotFor([{ locator: "item 3" }], "row 12", sheets, null)).toEqual({ sheet: QA, cell: "D12" });
  });

  it("lists each label as a question with its own cell, and the filled working copy comes back as answers, not typing outside them", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Example Health", issuer_name: "Example Health", lifecycle_state: "drafting", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    madeDirs.push(exportDir(rfp.rfp_id), path.join(process.cwd(), "data", "uploads", rfp.rfp_id));
    const file = path.join(tmp, `${rfp.rfp_id}-Vendor Questions_Nov.26.xlsx`);
    await vendorWorkbook(file);
    const checksum = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const item = db
      .insert(package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Vendor Questions_Nov.26.xlsx", normalized_display_name: "Vendor Questions_Nov.26.xlsx", captured_by: "test", storage_reference: file, checksum, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", document_type: "questionnaire" })
      .returning()
      .get();

    await decomposeRequirements(db, createExtractStubGateway(), rfp.rfp_id, "c1");
    const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp.rfp_id)).orderBy(asc(requirements.ordinal)).all();
    const profile = rows.filter((r) => r.answer_slot?.sheet === INFO);
    expect(profile.map((r) => [r.requirement_text.split("\t")[0], r.answer_slot!.cell])).toEqual([
      ["Vendor Legal Company Name", "B12"],
      ["Corporate Headquarters Location", "D12"],
      ["Primary Contact Person & Title", "B13"],
      ["Proposed Delivery Location(s) (City/Country)", "D13"],
      ["Contact Email & Phone Number", "B14"],
      ["Total Number of Employees Globally", "D14"],
      ["Submission Date", "B15"],
      ["Authorized Signatory & Title", "D15"],
    ]);
    expect(profile.every((r) => r.kind === "question")).toBe(true);
    // The scorecard's cells are its own questions' only.
    const scorecard = rows.filter((r) => r.answer_slot?.sheet === QA);
    expect(scorecard.every((r) => /scorecard item/.test(r.requirement_text))).toBe(true);

    // The writer's copy: the eight cells typed in, as words.
    const copy = await fillQuestionnaire(db, rfp.rfp_id, item.package_item_id, "former.writer", { mode: "working" });
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(copy.path);
    const typed: Record<string, string> = { B12: "Transworld Systems Inc.", D12: "500 Virginia Drive, Suite 514, Fort Washington, PA 19034", B13: "Pat Lee", D13: "Pat to provide.", B14: "863-698-9769", D14: "10000", B15: "18-Dec-26", D15: "Joel Petersen, President" };
    for (const [cell, text] of Object.entries(typed)) book.getWorksheet(INFO)!.getCell(cell).value = text;
    const r = await importExcelCopy(db, { rfp_id: rfp.rfp_id, file_name: "WORKING COPY - Vendor Questions_Nov.26.xlsx", buffer: Buffer.from(await book.xlsx.writeBuffer()), actor_id: "former.writer" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.excel.outside).toBe(0);
    expect(r.changed).toBe(8);
    const byId = new Map(profile.map((p) => [p.requirement_id, p.answer_slot!.cell]));
    const proposed = db.select().from(proposed_changes).all().map((c) => [byId.get(c.target_id), c.proposed_text]);
    expect(new Map(proposed as Array<[string, string]>)).toEqual(new Map(Object.entries(typed)));
    expect(db.select().from(document_imports).all()).toHaveLength(1);
  });
});
