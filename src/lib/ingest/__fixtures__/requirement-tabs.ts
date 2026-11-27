import ExcelJS from "exceljs";

/**
 * A workbook of "requirements tabs", with invented words, in the shapes that tripped the reader:
 * - a criteria tab whose X columns are "Does Not Meet Qualification" and "Meets Qualification";
 * - a references tab: one row per field, one column per reference ("REFERENCE #1" to "#3");
 * - a tab whose question header names a section ("A - Setup"), with a hidden column, and a second
 *   section ("B - Reports") that repeats the header row inside the sheet;
 * - a tab whose question column has no header words at all;
 * - a pricing tab with a "Fee Structure & Rate" column beside the comment, where the buyer already filled one row's fee.
 */
export const REQUIREMENT_TABS = {
  criteria: "TAB 2 - CRITERIA",
  references: "TAB 3 - REFERENCES",
  implementation: "TAB 5 - ROLLOUT",
  technology: "TAB 6 - SYSTEMS",
  pricing: "TAB 8 - PRICES",
} as const;

/** The buyer's own words in the Filing fees row's Fee Structure & Rate cell (C6). */
export const PRICING_SET_BY_BUYER = "Set by the court; do not change";

const NOTE = "Note: mark one column per row and explain in the comment.";

export async function requirementTabsWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  const criteria = wb.addWorksheet(REQUIREMENT_TABS.criteria);
  criteria.addRow([REQUIREMENT_TABS.criteria]);
  criteria.addRow([NOTE]);
  criteria.addRow(["Item No.", "Criteria and Details Wanted", "Does Not Meet Qualification", "Meets Qualification", "Comment"]);
  criteria.addRow(["1.0", "Tell us who owns your company.", "", "", ""]);
  criteria.addRow(["2.0", "Tell us how long you have done this work.", "", "", ""]);
  criteria.addRow(["3.0", "List the teams that would serve us.", "", "", ""]);

  const refs = wb.addWorksheet(REQUIREMENT_TABS.references);
  refs.addRow([REQUIREMENT_TABS.references]);
  refs.addRow(["Note: give three customers we may call."]);
  refs.addRow(["INFORMATION REQUESTED", "REFERENCE #1", "REFERENCE #2", "REFERENCE #3"]);
  for (const field of ["Customer", "Address", "Town", "Person to call", "Phone", "Years served"]) refs.addRow([field, "", "", ""]);

  const impl = wb.addWorksheet(REQUIREMENT_TABS.implementation);
  impl.getColumn(2).hidden = true;
  impl.addRow([REQUIREMENT_TABS.implementation]);
  impl.addRow([NOTE]);
  impl.addRow(["Item No.", "", "A - Setup", "Does Not Meet Requirement", "Meets Requirement", "Comment"]);
  impl.addRow(["1.0", "", "Explain how a new customer starts with you.", "", "", ""]);
  impl.addRow(["2.0", "", "Say how many days setup takes.", "", "", ""]);
  impl.addRow(["3.0", "", "Explain the lessons you give our staff.", "", "", ""]);
  impl.addRow(["Item No.", "", "B - Reports", "Does Not Meet Requirement", "Meets Requirement", ""]);
  impl.addRow(["1.0", "", "Explain how you tell us the status of open work.", "", "", ""]);
  impl.addRow(["2.0", "", "Explain what slows the work down and how you report it.", "", "", ""]);

  const tech = wb.addWorksheet(REQUIREMENT_TABS.technology);
  tech.addRow([REQUIREMENT_TABS.technology]);
  tech.addRow([NOTE]);
  tech.addRow(["Item No.", "", "Does Not Meet Requirement", "Meets Requirement", "Comment"]);
  tech.addRow(["1.0", "Explain the system your team works in.", "", "", ""]);
  tech.addRow(["2.0", "Explain what our staff can see online.", "", "", ""]);
  tech.addRow(["3.0", "Explain how you keep our data safe.", "", "", ""]);

  const pricing = wb.addWorksheet(REQUIREMENT_TABS.pricing);
  pricing.addRow([REQUIREMENT_TABS.pricing]);
  pricing.addRow(["Note: give a fee for each service."]);
  pricing.addRow(["", "SERVICE", "Fee Structure & Rate", "COMMENT"]);
  pricing.addRow(["1.0", "Collecting small balances", "", ""]);
  pricing.addRow(["2.0", "Collecting large balances", "", ""]);
  pricing.addRow(["3.0", "Filing fees", PRICING_SET_BY_BUYER, ""]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
