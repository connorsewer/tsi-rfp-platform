import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AlignmentType, Document, HeadingLevel, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import ExcelJS from "exceljs";
import { afterAll, describe, expect, it } from "vitest";
import { EXELON_SHEET, exelonLikeWorkbook } from "../__fixtures__/exelon-like";
import { readZipEntryText } from "../text/docx";
import { docxReader, docxXmlPassages, textPassages, xlsxReader } from "./office";
import { tablesOf } from "./tables";
import type { PassageRead } from "./types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "passages-office-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const covered = (r: PassageRead) => r.passages.reduce((n, p) => n + p.chars, 0);

describe("Word passages", () => {
  it("cuts headings, paragraphs, each list item and each table row, with every character covered", async () => {
    const doc = new Document({
      numbering: {
        config: [{ reference: "num", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "4.%1", alignment: AlignmentType.START }] }],
      },
      sections: [
        {
          children: [
            new Paragraph({ text: "Scope of Work", heading: HeadingLevel.HEADING_1 }),
            new Paragraph({ text: "4.3.2 The Contractor shall provide monthly reports." }),
            new Paragraph({ text: "Describe your data migration approach.", numbering: { reference: "num", level: 0 } }),
            new Paragraph({ text: "Describe your training plan.", numbering: { reference: "num", level: 0 } }),
            new Paragraph({ text: "Encryption at rest", bullet: { level: 0 } }),
            new Table({
              rows: [
                new TableRow({ children: [new TableCell({ children: [new Paragraph("Q1")] }), new TableCell({ children: [new Paragraph("What is your uptime SLA?")] })] }),
                new TableRow({ children: [new TableCell({ children: [new Paragraph("")] }), new TableCell({ children: [new Paragraph("")] })] }),
              ],
            }),
          ],
        },
      ],
    });
    const file = path.join(dir, "rfp.docx");
    fs.writeFileSync(file, await Packer.toBuffer(doc));

    const r = await docxReader().read(file);
    expect(covered(r)).toBe(r.source_chars);
    expect(r.passages.map((p) => [p.shape, p.label, p.text])).toEqual([
      ["heading", null, "Scope of Work"],
      ["list_item", "4.3.2", "4.3.2 The Contractor shall provide monthly reports."],
      ["list_item", null, "Describe your data migration approach."],
      ["list_item", null, "Describe your training plan."],
      ["list_item", null, "Encryption at rest"],
      ["table_row", "Q1", "Q1\tWhat is your uptime SLA?"],
    ]);
    // Word's own numbering ("4.1", "4.2") isn't in the text: position is kept, never passed off as the buyer's number.
    expect(r.passages[3].style.list).toEqual({ ordered: true, level: 0, index: 2 });
    expect(r.passages[0].style.level).toBe(1);
  });

  it("reads document.xml straight when mammoth can't, still covering every character", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>1. Pricing</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Fee &amp; rate</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const r = docxXmlPassages(xml);
    expect(r.passages.map((p) => [p.shape, p.label, p.text])).toEqual([
      ["list_item", "1", "1. Pricing"],
      ["table_row", null, "A\tFee & rate"],
    ]);
    expect(covered(r)).toBe(r.source_chars);
  });
});

describe("Word tables whole (D-651)", () => {
  const cell = (text: string, extra = {}) => new TableCell({ children: [new Paragraph(text)], ...extra });
  const blank = () => new TableRow({ children: ["", "", ""].map((t) => cell(t)) });

  it("keeps the header row, every column and the blank rows a form leaves to fill in", async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph("Table 1-5: KPI Comparison Template"),
            new Table({ rows: [new TableRow({ tableHeader: true, children: ["KPI Name", "Target", "Actual"].map((t) => cell(t)) }), blank(), new TableRow({ children: [cell("Speed of answer"), cell(""), cell("")] }), blank()] }),
          ],
        },
      ],
    });
    const file = path.join(dir, "form.docx");
    fs.writeFileSync(file, await Packer.toBuffer(doc));
    const [table] = tablesOf((await docxReader().read(file)).passages);
    expect(table).toMatchObject({ caption: "Table 1-5: KPI Comparison Template", header_rows: 1, merges: [] });
    expect(table.rows).toEqual([["KPI Name", "Target", "Actual"], ["", "", ""], ["Speed of answer", "", ""], ["", "", ""]]);
  });

  it("takes the first row as the header when the file marks every row as one", async () => {
    const rows = [["Measure", "Result"], ["Calls answered", ""], ["Complaints", ""]].map((r) => new TableRow({ tableHeader: true, children: r.map((t) => cell(t)) }));
    const file = path.join(dir, "all-headers.docx");
    fs.writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children: [new Table({ rows })] }] })));
    expect(tablesOf((await docxReader().read(file)).passages)[0].header_rows).toBe(1);
  });

  it("puts merged cells back in their columns, the same through mammoth and through document.xml", async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Table({
              rows: [
                new TableRow({ children: [cell("Training modules", { columnSpan: 3 })] }),
                new TableRow({ children: [cell("Basics", { rowSpan: 2 }), cell("Overview"), cell("2 hours")] }),
                new TableRow({ children: [cell("Compliance"), cell("")] }),
              ],
            }),
          ],
        },
      ],
    });
    const file = path.join(dir, "merged.docx");
    fs.writeFileSync(file, await Packer.toBuffer(doc));
    const xml = readZipEntryText(fs.readFileSync(file), "word/document.xml")!;
    for (const read of [await docxReader().read(file), docxXmlPassages(xml)]) {
      const [table] = tablesOf(read.passages);
      expect(table.rows).toEqual([["Training modules", "", ""], ["Basics", "Overview", "2 hours"], ["", "Compliance", ""]]);
      expect(table.merges).toEqual([
        { row: 0, col: 0, across: 3, down: 1 },
        { row: 1, col: 0, across: 1, down: 2 },
      ]);
    }
  });
});

describe("Excel passages", () => {
  it("makes one passage per row with text, the item number from the first cell, hidden sheets left out", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Questions");
    sheet.addRow(["ID", "Question", "Answer"]);
    sheet.addRow(["1.1", "Describe your security program.", ""]);
    sheet.addRow([]);
    sheet.addRow(["Q2", "List your certifications.", ""]);
    sheet.mergeCells("A6:C6");
    sheet.getCell("A6").value = "Section B: Pricing";
    const hidden = wb.addWorksheet("Lists", { state: "hidden" });
    hidden.addRow(["Yes", "No"]);
    const file = path.join(dir, "q.xlsx");
    await wb.xlsx.writeFile(file);

    const r = await xlsxReader().read(file);
    expect(covered(r)).toBe(r.source_chars);
    expect(r.passages.map((p) => [p.locator, p.label, p.text])).toEqual([
      ["Questions row 1", null, "ID\tQuestion\tAnswer"],
      ["Questions row 2", "1.1", "1.1\tDescribe your security program."],
      ["Questions row 4", "Q2", "Q2\tList your certifications."],
      ["Questions row 6", "Section B", "Section B: Pricing"],
    ]);
    expect(r.left_out).toBe("Excel hides 1 hidden sheet (Lists) from the bidder, so Signet did not read them.");
    expect(r.passages[1].text.slice(r.passages[1].body_start)).toBe("Describe your security program.");
  });
});

describe("Excel passages read as the bidder sees the workbook (D-461, PECO questionnaire)", () => {
  it("leaves out hidden columns, rows and sheets, and puts each row's dropdown choices on its passage", async () => {
    const file = path.join(dir, "exelon.xlsx");
    fs.writeFileSync(file, await exelonLikeWorkbook());
    const r = await xlsxReader().read(file);

    const row = (n: number) => r.passages.find((p) => p.locator === `${EXELON_SHEET} row ${n}`);
    // No buyer system id, no hidden list sheet, no hidden copy of the questionnaire, no hidden row.
    expect(r.passages.map((p) => p.locator)).toEqual([2, 3, 6, 7, 8, 9, 10].map((n) => `${EXELON_SHEET} row ${n}`));
    expect(row(2)!.text).toBe("Questionnaire Name:\tBidder Contact Information");
    expect(r.passages.some((p) => /[0-9a-f]{8}-[0-9a-f]{4}-/.test(p.text))).toBe(false);
    // Each question carries its own list, read down its column, never across the list sheet's row.
    expect(row(7)!.text).toBe("Profile\t1-1\tIs your supplier profile up to date?\tSelect");
    expect(row(7)!.style.choices).toEqual([{ column: "F", options: ["Select", "Yes, the profile is up to date", "No, we will update it"] }]);
    expect(row(8)!.style.choices).toEqual([{ column: "F", options: ["Yes", "No", "N/A"] }]);
    expect(row(9)!.style.choices).toEqual([{ column: "F", options: ["Select", "We accept the terms", "We accept with exceptions"] }]);
    expect(row(10)!.style.choices).toEqual([{ column: "F", options: ["Select", "We accept the payment method"] }]);
    expect(row(6)!.style.choices).toBeUndefined();
    // Every character read is in a passage; what was left out is named.
    expect(covered(r)).toBe(r.source_chars);
    expect(r.left_out).toBe("Excel hides 2 hidden sheets (atadateM, eriannoitseuQ), 1 hidden column, 1 hidden row from the bidder, so Signet did not read them.");
  });
});

describe("Text passages", () => {
  it("splits at blank lines and at lines that open a numbered item", () => {
    const r = textPassages("NOTICE TO VENDORS\n\n1. Submit by Friday.\n2. Include pricing\n   for each year.\n\nThe award goes to the best value.\n");
    expect(r.passages.map((p) => [p.shape, p.label, p.text])).toEqual([
      ["paragraph", null, "NOTICE TO VENDORS"],
      ["list_item", "1", "1. Submit by Friday."],
      ["list_item", "2", "2. Include pricing for each year."],
      ["paragraph", null, "The award goes to the best value."],
    ]);
    expect(covered(r)).toBe(r.source_chars);
  });
});
