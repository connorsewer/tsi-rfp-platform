import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, describe, expect, it } from "vitest";
import { PROPOSAL_TYPES } from "@/lib/library/upload-types";
import { FORMATS, pdfSavedOn, proposalFormatOf, splitPdf, splitWorkbook } from "./proposal-formats";

const dir = mkdtempSync(path.join(tmpdir(), "proposal-formats-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function workbook(name: string, build: (book: ExcelJS.Workbook) => void): Promise<string> {
  const book = new ExcelJS.Workbook();
  build(book);
  const file = path.join(dir, name);
  await book.xlsx.writeFile(file);
  return file;
}

const FOOTER = "TSI PROPRIETARY AND CONFIDENTIAL";

/** A PDF as Word saves one: bold headings, plain answers, the legend and a page number at the foot of every page. */
async function pdf(name: string, pages: Array<Array<{ bold?: boolean; text: string }>>, modDate?: Date): Promise<string> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  pages.forEach((lines, i) => {
    const page = doc.addPage([612, 792]);
    let y = 720;
    for (const l of lines) {
      if (l.bold) y -= 12;
      page.drawText(l.text, { x: 72, y, size: l.bold ? 13 : 11, font: l.bold ? bold : regular });
      y -= 18;
    }
    page.drawText(FOOTER, { x: 72, y: 40, size: 8, font: regular });
    page.drawText(String(i + 1), { x: 540, y: 40, size: 8, font: regular });
  });
  if (modDate) doc.setModificationDate(modDate);
  const file = path.join(dir, name);
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

describe("a filled workbook (D-533)", () => {
  it("takes each answer from the column whose header names it, never the buyer's guidance beside it", async () => {
    const file = await workbook("filled.xlsx", (book) => {
      const s = book.addWorksheet("Requirements");
      s.addRow(["Item No.", "Requirement", "Guidance", "Vendor Comments"]);
      s.addRow(["1", "Describe your dispute process.", "The buyer expects a written policy and timelines for each step.", "TSI logs every dispute and answers within 30 days."]);
      s.addRow(["2", "Describe your quality program.", "Include call monitoring and scoring of each agent.", "Quality analysts score 5 calls per agent each month."]);
      s.addRow(["3", "Describe your training.", "List the courses and how often they repeat.", ""]);
      const other = book.addWorksheet("Notes");
      other.addRow(["Topic", "Description", "Owner"]);
      other.addRow(["Kickoff", "Meet the buyer in the first week of the contract term.", "Account manager"]);
      other.addRow(["Reports", "Monthly report on the fifth business day of each month.", "Client services"]);
    });
    const split = await splitWorkbook(file);
    expect(split.pieces.map((p) => [p.question, p.answer, p.section])).toEqual([
      ["1 Describe your dispute process.", "TSI logs every dispute and answers within 30 days.", "Requirements"],
      ["2 Describe your quality program.", "Quality analysts score 5 calls per agent each month.", "Requirements"],
    ]);
    expect(split.pieces.every((p) => p.kind === "question")).toBe(true);
    expect(split.left_out).toEqual(["the sheet Notes, with no answers"]);
  });

  it("reads a PECO layout: the options column is the buyer's, and a yes or no sits above the narrative", async () => {
    const file = await workbook("peco.xlsx", (book) => {
      const s = book.addWorksheet("Questionnaire");
      s.addRow(["QUESTION NUMBER", "QUESTION", "RESPONSE OPTIONS", "Yes/No", "RESPONSE TO QUESTION"]);
      s.addRow(["Q1", "Do you hold a collection license in Pennsylvania?", "Yes; No", "Yes", "TSI holds license 12345, renewed each year."]);
      s.addRow(["Q2", "Do you subcontract any work?", "Yes; No", "No", ""]);
      s.addRow(["Q3", "Describe your escalation path.", "Free text", "", "Escalations go to the account manager, then the director."]);
      book.addWorksheet("Lists", { state: "hidden" }).addRow(["Yes", "No"]);
    });
    const split = await splitWorkbook(file);
    expect(split.pieces.map((p) => [p.question, p.answer])).toEqual([
      ["Q1 Do you hold a collection license in Pennsylvania?", "Yes\nTSI holds license 12345, renewed each year."],
      ["Q2 Do you subcontract any work?", "No"],
      ["Q3 Describe your escalation path.", "Escalations go to the account manager, then the director."],
    ]);
    expect(split.left_out).toEqual(["1 hidden sheet"]);
  });

  it("finds nothing on a sheet whose answer column has no header, rather than guess one", async () => {
    const file = await workbook("unlabelled.xlsx", (book) => {
      const s = book.addWorksheet("Sheet1");
      s.addRow(["#", "Question", "Notes"]);
      s.addRow(["1", "Describe your dispute process.", "TSI logs every dispute."]);
      s.addRow(["2", "Describe your quality program.", ""]);
      s.addRow(["3", "Describe your training.", ""]);
    });
    expect((await splitWorkbook(file)).pieces).toEqual([]);
  });
});

describe("a PDF (D-533)", () => {
  // The shared reader marks a header or footer as furniture once it repeats on 3 pages or more.
  it("splits by its headings, and the running legend and page numbers never enter an answer", async () => {
    const file = await pdf(
      "response.pdf",
      [
        [
          { text: "Response to Request for Proposal" },
          { bold: true, text: "Dispute Management" },
          { text: "TSI logs every dispute in its system of record." },
          { text: "Each dispute is answered within 30 days." },
          { bold: true, text: "Quality Assurance" },
          { text: "Quality analysts score 5 calls per agent each month." },
        ],
        [
          { bold: true, text: "Training" },
          { text: "New agents complete 4 weeks of training before their first call." },
        ],
        [
          { bold: true, text: "Reporting" },
          { text: "Monthly reports arrive on the fifth business day." },
        ],
      ],
      new Date("2026-10-14T15:00:00Z"),
    );
    const split = await splitPdf(file);
    expect(split.pieces.map((p) => p.question)).toEqual(["Dispute Management", "Quality Assurance", "Training", "Reporting"]);
    expect(split.pieces[0].answer).toContain("answered within 30 days");
    expect(split.pieces.every((p) => p.kind === "section")).toBe(true);
    for (const p of split.pieces) {
      expect(p.answer).not.toContain(FOOTER);
      expect(p.answer).not.toMatch(/^\d+$/m);
    }
    expect(split.left_out).toEqual(["page headers and footers"]);
    expect(pdfSavedOn(file)).toBe("2026-10-14");
  });

  it("gives nothing for a PDF with no headings", async () => {
    const file = await pdf("flat.pdf", [[{ text: "Only plain text here." }], [{ text: "And here." }]]);
    expect((await splitPdf(file)).pieces).toEqual([]);
  });
});

describe("the format registry", () => {
  it("offers in the picker exactly the types it has a reader for", () => {
    expect(Object.keys(FORMATS).sort()).toEqual([...PROPOSAL_TYPES].sort());
    expect(proposalFormatOf("TSI Response.XLSX")?.kind).toBe("workbook");
    expect(proposalFormatOf("old.xls")).toBeNull();
    expect(proposalFormatOf("old.doc")).toBeNull();
  });
});
