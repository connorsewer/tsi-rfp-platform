import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import { EXELON_SHEET, exelonLikeWorkbook } from "../__fixtures__/exelon-like";
import { makeXlsxFixture } from "../__fixtures__/make";
import { REQUIREMENT_TABS, requirementTabsWorkbook } from "../__fixtures__/requirement-tabs";
import { extractXlsxText, questionnaireLayoutForFile } from "./xlsx";

const fixturePath = path.join(__dirname, "..", "__fixtures__", "sample-xlsx.xlsx");

describe("xlsx text and layout", () => {
  beforeAll(async () => {
    await makeXlsxFixture(fixturePath);
  });
  afterAll(() => {
    fs.rmSync(fixturePath, { force: true });
  });

  it("chunks carry 'sheet row N' locators", async () => {
    const { chunks } = await extractXlsxText(fixturePath);
    expect(chunks).toHaveLength(4); // header + 3 data rows
    expect(chunks[0].locator_value).toBe("Questionnaire row 1");
    expect(chunks[1].locator_value).toBe("Questionnaire row 2");
    expect(chunks[1].text).toContain("B: Describe your security program.");
  });

  it("finds the question and answer columns on a fixture with a filled question column and an empty answer column", async () => {
    const layouts = await questionnaireLayoutForFile(fixturePath);
    const sheet = layouts.find((l) => l.sheet === "Questionnaire");
    expect(sheet).toBeDefined();
    expect(sheet!.question_column_letter).toBe("B");
    expect(sheet!.answer_column_letter).toBe("C");
    expect(sheet!.row_count).toBe(3);
  });
});

describe("a buyer system's export with hidden ids, list sheets and a hidden copy (D-461, PECO)", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-exelon-")), "q.xlsx");
  beforeAll(async () => fs.writeFileSync(file, await exelonLikeWorkbook()));
  afterAll(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));

  it("page text has only what Excel shows", async () => {
    const { chunks } = await extractXlsxText(file);
    expect(chunks.map((c) => c.locator_value)).toEqual([2, 3, 6, 7, 8, 9, 10].map((n) => `${EXELON_SHEET} row ${n}`));
    expect(chunks[0].text).toBe("B: Questionnaire Name: | E: Bidder Contact Information");
  });

  it("finds the questionnaire on the visible sheet only, never in the hidden column", async () => {
    const layouts = await questionnaireLayoutForFile(file);
    expect(layouts.map((l) => l.sheet)).toEqual([EXELON_SHEET]);
    expect(layouts[0].question_column_letter).toBe("D");
    expect(layouts[0].question_rows).toEqual([7, 8, 9, 10]);
    // The answer goes in RESPONSE TO QUESTION, never over the RESPONSE OPTIONS the buyer listed.
    expect(layouts[0].answer_column_letter).toBe("F");
    expect(layouts[0].field_columns).toEqual([]);
    expect(layouts[0].id_column).toBe(3);
  });
});

describe("header-aware layout on a filled questionnaire (Appendix E shape)", () => {
  const filledPath = path.join(__dirname, "..", "__fixtures__", "filled-appendix.xlsx");
  beforeAll(async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const cover = wb.addWorksheet("Instructions");
    cover.addRow(["Response Form", "Response Form", "Response Form"]);
    cover.addRow(["Proponent Instructions:"]);
    cover.addRow(["", "Read every tab and respond in the space provided."]);
    cover.addRow(["", "Attach supporting documents as requested."]);
    const ws = wb.addWorksheet("Experience");
    ws.addRow(["Appendix E - Experience", "", "Appendix E - Experience"]);
    ws.addRow(["ID", "", "Rated Critieria", "Priority", "Proponent Substantiation"]); // header on row 2, typo kept on purpose
    ws.addRow(["2", "", "Each proponent should include:", "", ""]);
    ws.addRow(["", "", "General", "General", "General"]); // merged section heading
    ws.addRow(["2.01", "", "a brief description of the proponent;", "H", "TSI Canada is a specialist provider operating since 1964 with a long answer here."]);
    ws.addRow(["2.02", "", "prior deliveries relevant to the scope;", "H", "Another long substantiation paragraph that is longer than the question text itself."]);
    await wb.xlsx.writeFile(filledPath);
  });
  afterAll(() => fs.rmSync(filledPath, { force: true }));

  it("picks columns by header keywords, skips the cover tab and merged headings", async () => {
    const layouts = await questionnaireLayoutForFile(filledPath);
    expect(layouts.map((l) => l.sheet)).toEqual(["Experience"]);
    const l = layouts[0];
    expect(l.header_row).toBe(2);
    expect(l.id_column).toBe(1);
    expect(l.question_column_letter).toBe("C");
    expect(l.answer_column_letter).toBe("E");
    expect(l.question_rows).toEqual([3, 5, 6]);
    expect(l.field_columns).toEqual([]);
  });
});

describe("a sheet with a mark beside the answer (UCLA Tab 2 shape)", () => {
  const uclaPath = path.join(__dirname, "..", "__fixtures__", "ucla-tab2.xlsx");
  beforeAll(async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("TAB 2 - Business Criteria");
    ws.addRow(["TAB 2 - BUSINESS CRITERIA"]);
    ws.addRow(["Instructions: Please provide a response to each comment listed. Lack of comments may render the proposal non-responsive."]);
    ws.addRow(["Item No.", "Business Criteria and Other Information Requested", "Does Not Meet Qualification", "Meets Qualification", "Comment"]);
    ws.addRow(["1.0", "Provide a brief overview of your organization, including ownership over the last 5 years and number of years in business."]);
    ws.addRow(["2.0", "Please explain the general qualifications and overview of your organization."]);
    ws.addRow(["3.0", "Describe your healthcare-focused legal practice."]);
    await wb.xlsx.writeFile(uclaPath);
  });
  afterAll(() => fs.rmSync(uclaPath, { force: true }));

  it("answers in Comment, reads Item No. as the number, and never writes the answer in a Meets column", async () => {
    const [l] = await questionnaireLayoutForFile(uclaPath);
    expect(l.header_row).toBe(3);
    expect(l.id_column).toBe(1);
    expect(l.question_column_letter).toBe("B");
    expect(l.answer_column_letter).toBe("E");
    expect(l.question_rows).toEqual([4, 5, 6]);
  });
});

describe("requirements tabs: a section name or no words over the question, and a second header row inside the sheet (D-561)", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-tabs-")), "tabs.xlsx");
  beforeAll(async () => fs.writeFileSync(file, await requirementTabsWorkbook()));
  afterAll(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const tab = async (name: string) => (await questionnaireLayoutForFile(file)).find((l) => l.sheet === name)!;

  it("reads the question under a section name, never in a Meets column, and answers in Comment", async () => {
    const l = await tab(REQUIREMENT_TABS.implementation);
    expect([l.question_column_letter, l.answer_column_letter]).toEqual(["C", "F"]);
  });

  it("never gives the repeated header row (B - Reports) an answer cell, and keeps every item under it", async () => {
    const l = await tab(REQUIREMENT_TABS.implementation);
    expect(l.question_rows).toEqual([4, 5, 6, 8, 9]);
  });

  it("reads the question in a column whose header has no words", async () => {
    const l = await tab(REQUIREMENT_TABS.technology);
    expect([l.question_column_letter, l.answer_column_letter, l.question_rows]).toEqual(["B", "E", [4, 5, 6]]);
  });

  it("keeps a question row whose answer and yes/no cells hold the header's words as a placeholder", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Placeholders");
    ws.addRow(["#", "Requirement", "Yes/No", "Response"]);
    ws.addRow(["1", "Describe your onboarding process.", "Yes/No", "Response"]);
    ws.addRow(["2", "Describe your training program.", "Yes/No", "Response"]);
    ws.addRow(["3", "Describe your escalation path.", "", ""]);
    const placeholders = path.join(path.dirname(file), "placeholders.xlsx");
    await wb.xlsx.writeFile(placeholders);
    const [l] = await questionnaireLayoutForFile(placeholders);
    expect(l.question_rows).toEqual([2, 3, 4]);
  });

  it("reads the references grid: one question per field, its first reference as the answer cell and the others as cells of the same row (D-563)", async () => {
    const l = await tab(REQUIREMENT_TABS.references);
    expect([l.question_column_letter, l.answer_column_letter, l.answer_label, l.question_rows]).toEqual(["A", "B", "REFERENCE #1", [4, 5, 6, 7, 8, 9]]);
    expect(l.field_columns).toEqual([
      { column: 3, letter: "C", label: "REFERENCE #2", held: [] },
      { column: 4, letter: "D", label: "REFERENCE #3", held: [] },
    ]);
  });

  it("reads Fee Structure & Rate as a second cell of each service row, beside the comment, and names the row where the buyer filled it (D-563)", async () => {
    const l = await tab(REQUIREMENT_TABS.pricing);
    expect([l.answer_column_letter, l.answer_label, l.field_columns]).toEqual(["D", "COMMENT", [{ column: 3, letter: "C", label: "Fee Structure & Rate", held: [6] }]]);
  });

  it("finds no extra cells on a sheet with one answer per row, and never a mark column (D-563)", async () => {
    for (const name of [REQUIREMENT_TABS.criteria, REQUIREMENT_TABS.implementation, REQUIREMENT_TABS.technology]) expect((await tab(name)).field_columns).toEqual([]);
  });

  it("never offers a column the buyer keeps for its own score (D-563)", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Scored");
    ws.addRow(["Item", "Requirement", "Response", "Evaluator Score", "Points"]);
    ws.addRow(["1", "Describe your onboarding process.", "", "", ""]);
    ws.addRow(["2", "Describe your training program.", "", "", ""]);
    const scored = path.join(path.dirname(file), "scored.xlsx");
    await wb.xlsx.writeFile(scored);
    const [l] = await questionnaireLayoutForFile(scored);
    expect([l.answer_column_letter, l.field_columns]).toEqual(["C", []]);
  });

  it("never offers the buyer's own columns, and keeps a field TSI fills (D-563)", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const fields = async (header: string[]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Sheet");
      ws.addRow(header);
      ws.addRow(header.map((h) => (h === "Requirement" ? "Describe your onboarding process." : h === "#" ? "1" : "")));
      ws.addRow(header.map((h) => (h === "Requirement" ? "Describe your training program." : h === "#" ? "2" : "")));
      const f = path.join(path.dirname(file), "buyer-columns.xlsx");
      await wb.xlsx.writeFile(f);
      const [l] = await questionnaireLayoutForFile(f);
      return l.field_columns.map((c) => c.label);
    };
    for (const own of ["Buyer Clarification", "Agency Notes", "Purchaser Comments", "Owner", "Clarification", "Date", "Date Requested", "Date Received"])
      expect(await fields(["#", "Requirement", "Response", own])).toEqual([]);
    expect(await fields(["#", "Requirement", "Response", "Page Reference"])).toEqual(["Page Reference"]);
  });

  it("keeps the criteria tab as it was read before", async () => {
    const l = await tab(REQUIREMENT_TABS.criteria);
    expect([l.question_column_letter, l.answer_column_letter, l.question_rows]).toEqual(["B", "E", [4, 5, 6]]);
  });
});

describe("a sheet with Yes/Partial/No marks and a comments column (NJNG Appendix 1 shape)", () => {
  const njPath = path.join(__dirname, "..", "__fixtures__", "njng-appendix.xlsx");
  beforeAll(async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const business = wb.addWorksheet("Business Requirements");
    business.addRow(["NJNG AR Collection Services - Business Requirements"]);
    business.addRow(["Item", "Area", "Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "COMMENTS / EVIDENCE"]);
    business.addRow(["General"]);
    business.mergeCells("A3:C3");
    business.addRow(["1", "SSO", "The application should have SSO capability."]);
    business.addRow(["2", "Security Roles", "The application should provide role-based access control"]);
    business.addRow(["Account Placement and Management (APM)"]);
    business.mergeCells("A6:C6");
    business.addRow(["1", "APM", "The system should have the capability to maintain configurable account statuses throughout the collection lifecycle-"]);
    business.addRow(["", "", "New Placement"]);
    business.addRow(["", "", "Active Collection"]);
    business.addRow(["2", "APM", "The system should have the ability to track all status changes."]);
    const tech = wb.addWorksheet("Technical Requirements");
    tech.addRow(["NJNG AR Collection Services - Technical Requirements"]);
    tech.addRow(["Item", "Area", "Requirement", "Detailed Requirement", "YES (PARTIAL)", "YES (FULLY)", "NO", "ADDITIONAL COST", "COMMENTS / EVIDENCE"]);
    tech.addRow(["1", "Architecture", "Solution architecture", "Describe the logical and physical architecture, major components, tenancy model and databases."]);
    tech.addRow(["2", "Architecture", "Deployment model", "Identify supported SaaS, hosted, private-cloud, and on-premises options."]);
    await wb.xlsx.writeFile(njPath);
  });
  afterAll(() => fs.rmSync(njPath, { force: true }));

  it("answers in COMMENTS / EVIDENCE, never in a YES or NO column", async () => {
    const [business, tech] = await questionnaireLayoutForFile(njPath);
    expect(business.answer_column_letter).toBe("G");
    expect(tech.answer_column_letter).toBe("I");
    // D-563: no extra cells, the X columns and ADDITIONAL COST are marks.
    expect([business.field_columns, tech.field_columns]).toEqual([[], []]);
  });

  it("reads Detailed Requirement as the question's words, not the two-word label", async () => {
    const [, tech] = await questionnaireLayoutForFile(njPath);
    expect(tech.question_column_letter).toBe("D");
    expect(tech.question_rows).toEqual([3, 4]);
  });

  it("skips section titles and folds unnumbered list lines into the item above", async () => {
    const [business] = await questionnaireLayoutForFile(njPath);
    expect(business.question_column_letter).toBe("C");
    expect(business.question_rows).toEqual([4, 5, 7, 10]);
  });
});

describe("cellText number formats (Write test pass: 1.10 read as 1.1)", () => {
  it("reads a number formatted with fixed decimals as the sheet shows it", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const { cellText } = await import("./workbook");
    const ws = new ExcelJS.Workbook().addWorksheet("Q");
    ws.getCell("A1").value = 1.1;
    ws.getCell("A1").numFmt = "0.00";
    ws.getCell("A2").value = 1.1;
    expect(cellText(ws.getCell("A1"))).toBe("1.10");
    expect(cellText(ws.getCell("A2"))).toBe("1.1");
  });
});

describe("a blank questionnaire with a Response Type column (Santander shape)", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-santander-")), "q.xlsx");
  beforeAll(async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Questionnaire");
    ws.addRow(["ID", "Category", "Question", "Response Type", "Required", "Y/N/N/A", "Vendor Response (Narrative/Table)"]);
    ws.addRow(["1", "Company", "Provide a brief overview of your company.", "Narrative", "Yes"]);
    ws.addRow(["2", "Fraud", "Do you screen new accounts for fraud?", "Y/N + Narrative", "Yes"]);
    await wb.xlsx.writeFile(file);
  });
  afterAll(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));

  it("writes the answer in the vendor's column, never in Response Type", async () => {
    const [l] = await questionnaireLayoutForFile(file);
    expect(l.question_column_letter).toBe("C");
    expect(l.answer_column_letter).toBe("G");
    expect(l.answer_by).toBe("header");
    expect(l.question_rows).toEqual([2, 3]);
  });
});

describe("the question column when no header names the question (D-550 review)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xlsx-fallback-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  async function layoutOf(name: string, rows: string[][]) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Q");
    for (const r of rows) ws.addRow(r);
    const file = path.join(dir, `${name}.xlsx`);
    await wb.xlsx.writeFile(file);
    const [l] = await questionnaireLayoutForFile(file);
    return l;
  }

  it("reads the questions under Minimum Qualifications, not the section letters", async () => {
    const l = await layoutOf("quals", [
      ["Section", "Minimum Qualifications", "Vendor Response"],
      ["A", "The vendor has five years of experience in first-party collections.", ""],
      ["B", "The vendor holds a collection license in every state where it works.", ""],
    ]);
    expect(l.question_column_letter).toBe("B");
    expect(l.answer_column_letter).toBe("C");
    expect(l.question_rows).toEqual([2, 3]);
  });

  it("reads the questions under Statement of Compliance", async () => {
    const l = await layoutOf("compliance", [
      ["Ref", "Statement of Compliance", "Vendor Response"],
      ["1", "The vendor will follow every federal and state collection law.", ""],
      ["2", "The vendor will keep all account data inside the United States.", ""],
    ]);
    expect(l.question_column_letter).toBe("B");
    expect(l.answer_column_letter).toBe("C");
    expect(l.question_rows).toEqual([2, 3]);
  });

  it("keeps a column headed \"Response Format: describe below\" as the answer column", async () => {
    const l = await layoutOf("format", [
      ["No.", "Question", "Response Format: describe below"],
      ["1", "Describe your approach to first-party collections.", ""],
      ["2", "Describe your reporting to the client.", ""],
    ]);
    expect(l.question_column_letter).toBe("B");
    expect(l.answer_column_letter).toBe("C");
  });
});
