import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PROPOSAL_TYPES } from "@/lib/library/upload-types";
import { FORMATS, pdfSavedOn, proposalFormatOf, splitPdf, splitWorkbook } from "./proposal-formats";

// The scan engine never runs on this path, whatever SCAN_READ says: the options are pinned here.
const asked = vi.hoisted(() => ({ opts: [] as unknown[] }));
vi.mock("@/lib/ingest/passages/pdf", async (real) => {
  const mod = await real<typeof import("@/lib/ingest/passages/pdf")>();
  return { ...mod, pdfReader: (opts: Parameters<typeof mod.pdfReader>[0]) => (asked.opts.push(opts), mod.pdfReader(opts)) };
});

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

  it("gives nothing from a sheet where a buyer's column could be the answer too, and names it", async () => {
    const file = await workbook("two-answers.xlsx", (book) => {
      const s = book.addWorksheet("Requirements");
      s.addRow(["Item No.", "Requirement", "Required Evidence", "Vendor Comments"]);
      s.addRow(["1", "Describe your dispute process.", "A written policy with timelines for each step.", "TSI logs every dispute and answers within 30 days."]);
      s.addRow(["2", "Describe your quality program.", "Call monitoring and scoring for each agent.", "Quality analysts score 5 calls per agent each month."]);
    });
    const split = await splitWorkbook(file);
    expect(split.pieces).toEqual([]);
    expect(split.left_out).toEqual(["the sheet Requirements, where more than one column could hold the answer"]);
  });

  it("never reads a buyer's compliance reference column as TSI's yes or no", async () => {
    const file = await workbook("compliance-ref.xlsx", (book) => {
      const s = book.addWorksheet("Requirements");
      s.addRow(["ID", "Requirement", "Compliance Reference", "Vendor Response"]);
      s.addRow(["1", "Encrypt data at rest.", "HIPAA 164.312", "TSI encrypts all client data at rest with AES-256."]);
      s.addRow(["2", "Report incidents.", "SOC2", ""]);
      s.addRow(["3", "Train staff yearly.", "HIPAA 164.308", "Every employee completes privacy training each year."]);
    });
    expect((await splitWorkbook(file)).pieces.map((p) => p.answer)).toEqual(["TSI encrypts all client data at rest with AES-256.", "Every employee completes privacy training each year."]);
  });

  it("never takes a formula or an error as an answer, only a formula's saved result", async () => {
    const file = await workbook("formulas.xlsx", (book) => {
      const s = book.addWorksheet("Questionnaire");
      s.addRow(["ID", "Question", "Response"]);
      s.addRow(["1", "Describe your licensing.", { formula: "Library!B2", result: "TSI holds every license a state requires." }]);
      s.addRow(["2", "Describe your bonding.", { formula: "Library!B3" }]);
      s.addRow(["3", "Describe your insurance.", { error: "#REF!" }]);
      s.addRow(["4", "Describe your audits.", "An outside firm audits TSI each year."]);
    });
    expect((await splitWorkbook(file)).pieces.map((p) => [p.question, p.answer])).toEqual([
      ["1 Describe your licensing.", "TSI holds every license a state requires."],
      ["4 Describe your audits.", "An outside firm audits TSI each year."],
    ]);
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

  // The shapes of two questionnaires TSI sent that gave no answers before (Santander and Panacea, Nov 2026);
  // the buyers' own files stay out of the repository, so their headers and layout are copied here.
  it("reads a Santander layout: Response Type says what kind of answer is wanted, and the vendor's column holds it", async () => {
    const file = await workbook("santander.xlsx", (book) => {
      book.addWorksheet("Vendor Info").addRow(["Vendor name", "Transworld Systems Inc."]);
      const s = book.addWorksheet("Questionnaire");
      s.addRow(["ID", "Category", "Question", "Response Type", "Required", "Y/N/N/A", "Vendor Response (Narrative/Table)", "Attachment(s) / URL(s)"]);
      s.addRow(["1", "Company", "Provide a brief overview of your company.", "Narrative", "Yes", "", "TSI has served clients since 1970.", ""]);
      s.addRow(["2", "Fraud", "Do you screen new accounts for fraud?", "Y/N + Narrative", "Yes", "Y", "Every new account is screened before work starts.", ""]);
      s.addRow(["3", "Fraud", "Describe your fraud reporting.", "Narrative", "No", "", "", ""]);
    });
    const split = await splitWorkbook(file);
    expect(split.pieces.map((p) => [p.question, p.answer])).toEqual([
      ["1 Provide a brief overview of your company.", "TSI has served clients since 1970."],
      ["2 Do you screen new accounts for fraud?", "Every new account is screened before work starts."],
    ]);
  });

  it("reads a Panacea layout: no header names the question, and TSI's long answers are never taken as the questions", async () => {
    const file = await workbook("panacea.xlsx", (book) => {
      const s = book.addWorksheet("Servicer RFP");
      s.addRow(["Category", "Response", "Other relevant information (links, visuals, etc)"]);
      s.addRow(["Company Overview & Experience", "", ""]);
      s.addRow(["Describe your company's history servicing student loans.", "Established in 1969, UAS was the first company to focus on servicing loans for schools, and it has grown with its clients every year since.", ""]);
      s.addRow(["What is your current portfolio?", "UAS services an active portfolio of loans for schools across the country, with balances of every size and age.", "Client reference available on request."]);
      s.addRow(["How do you handle borrower complaints?", "", ""]);
    });
    const split = await splitWorkbook(file);
    expect(split.pieces.map((p) => p.question)).toEqual(["Describe your company's history servicing student loans.", "What is your current portfolio?"]);
    expect(split.pieces[0].answer).toMatch(/^Established in 1969/);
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

  it("never asks the PDF reader for scans or the engine, whatever SCAN_READ says", async () => {
    asked.opts.length = 0;
    await splitPdf(await pdf("scan-on.pdf", [[{ bold: true, text: "Training" }, { text: "Four weeks." }]]));
    expect(asked.opts).toEqual([{ scans: false, ocr: false }]);
  });

  it("reads the saved day only when it is a real date", () => {
    const at = (name: string, body: string) => {
      const file = path.join(dir, name);
      writeFileSync(file, `%PDF-1.4\n${body}\n%%EOF`);
      return pdfSavedOn(file);
    };
    expect(at("bad-date.pdf", "<< /ModDate (D:20261399120000Z) >>")).toBeNull();
    expect(at("no-such-day.pdf", "<< /ModDate (D:20260231120000Z) >>")).toBeNull();
    // A picture's older date, saved after the file's own, never stands for the file's.
    expect(at("picture-date.pdf", "<< /ModDate (D:20261014120000Z) >>\n<xmp:ModifyDate>2019-05-01T00:00:00Z</xmp:ModifyDate>")).toBe("2026-10-14");
    expect(at("no-date.pdf", "<< /Producer (Word) >>")).toBeNull();
    // An incremental save appends the newer date.
    expect(at("two-dates.pdf", "<< /ModDate (D:20261001120000Z) >>\n<< /ModDate (D:20261014120000Z) >>")).toBe("2026-10-14");
    // A wrong clock's future day never wins over the real one.
    expect(at("future.pdf", "<< /ModDate (D:20261014120000Z) >>\n<< /ModDate (D:20991231120000Z) >>")).toBe("2026-10-14");
    expect(at("xmp.pdf", "<xmp:ModifyDate>2026-09-30T10:00:00Z</xmp:ModifyDate>")).toBe("2026-09-30");
    // The day is the team's: 01:20 UTC on the 20th is the 19th in Central, and a stated offset is read as given.
    expect(at("evening.pdf", "<< /ModDate (D:20261020012000Z) >>")).toBe("2026-10-19");
    expect(at("evening-offset.pdf", "<< /ModDate (D:20261019202000-05'00') >>")).toBe("2026-10-19");
    expect(at("evening-xmp.pdf", "<xmp:ModifyDate>2026-10-20T01:20:00Z</xmp:ModifyDate>")).toBe("2026-10-19");
    expect(at("no-time.pdf", "<< /ModDate (D:20261014) >>")).toBe("2026-10-14");
  });

  it("leaves out the pieces under a pricing heading, as Word does", async () => {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage([612, 792]);
    const lines: Array<[string, number, boolean]> = [
      ["Pricing", 16, true],
      ["Contingency Rates", 12, true],
      ["Year 1 is 18 percent of every dollar recovered.", 11, false],
      ["Approach", 16, true],
      ["Training", 12, true],
      ["New agents complete four weeks of training.", 11, false],
    ];
    let y = 720;
    for (const [text, size, isBold] of lines) {
      page.drawText(text, { x: 72, y, size, font: isBold ? bold : regular });
      y -= isBold ? 30 : 20;
    }
    const file = path.join(dir, "pricing.pdf");
    writeFileSync(file, await doc.save());
    const split = await splitPdf(file);
    expect(split.pieces.map((p) => [p.section, p.question])).toEqual([
      ["Pricing", "Contingency Rates"],
      ["Approach", "Training"],
    ]);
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
