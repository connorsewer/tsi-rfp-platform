import ExcelJS from "exceljs";

/**
 * A workbook shaped like a health system's "RFI Requirements Tabs" (UCLA, 11-23), with made-up words:
 * - a criteria tab whose X columns are "Does Not Meet Qualification" and "Meets Qualification";
 * - a references tab: one row per field, one column per reference ("REFERENCE #1" to "#3");
 * - an implementation tab whose question header names a section ("A - Project Management"), with a hidden
 *   column, and a second section ("B - Analytics") that repeats the header row inside the sheet;
 * - a technology tab whose question column has no header words at all;
 * - a pricing tab with a "Fee Structure & Rate" column beside the comment.
 */
export const UCLA_TABS = {
  criteria: "TAB 2 - BUSINESS CRITERIA",
  references: "TAB 3 - REFERENCES",
  implementation: "TAB 5 - IMPLEMENTATION",
  technology: "TAB 6 - TECHNOLOGY",
  pricing: "TAB 8 - PRICING TEMPLATE",
} as const;

const INSTRUCTIONS = "Instructions: The respondent should indicate whether or not each of the requirements can be met. An explanation must be provided in the Comments column.";

export async function uclaLikeWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  const criteria = wb.addWorksheet(UCLA_TABS.criteria);
  criteria.addRow([UCLA_TABS.criteria]);
  criteria.addRow([INSTRUCTIONS]);
  criteria.addRow(["Item No.", "Business Criteria and Other Information Requested", "Does Not Meet Qualification", "Meets Qualification", "Comment"]);
  criteria.addRow(["1.0", "Provide a brief overview of your organization.", "", "", ""]);
  criteria.addRow(["2.0", "Please explain the general qualifications of your organization.", "", "", ""]);
  criteria.addRow(["3.0", "Describe your healthcare-focused legal practice.", "", "", ""]);

  const refs = wb.addWorksheet(UCLA_TABS.references);
  refs.addRow([UCLA_TABS.references]);
  refs.addRow(["Instructions: The vendor shall submit reference information for a minimum of three (3) academic medical centers."]);
  refs.addRow(["INFORMATION REQUESTED", "REFERENCE #1", "REFERENCE #2", "REFERENCE #3"]);
  for (const field of ["Client Name", "Street Address", "City/State/Zip Code", "Contact Name/Title", "Contact Telephone Number", "Years of Engagement"]) refs.addRow([field, "", "", ""]);

  const impl = wb.addWorksheet(UCLA_TABS.implementation);
  impl.getColumn(2).hidden = true;
  impl.addRow([UCLA_TABS.implementation]);
  impl.addRow([INSTRUCTIONS]);
  impl.addRow(["Item No.", "", "A - Project Management", "Does Not Meet Requirement", "Meets Requirement", "Comment"]);
  impl.addRow(["1.0", "", "Describe your onboarding process.", "", "", ""]);
  impl.addRow(["2.0", "", "Describe the timeline required to begin accepting account referrals.", "", "", ""]);
  impl.addRow(["3.0", "", "Describe training provided to staff.", "", "", ""]);
  impl.addRow(["Item No.", "", "B - Analytics", "Does Not Meet Requirement", "Meets Requirement", ""]);
  impl.addRow(["1.0", "", "Describe typical methodology for providing status updates on assigned inventory.", "", "", ""]);
  impl.addRow(["2.0", "", "Describe ability to provide feedback on factors impacting recovery.", "", "", ""]);

  const tech = wb.addWorksheet(UCLA_TABS.technology);
  tech.addRow([UCLA_TABS.technology]);
  tech.addRow([INSTRUCTIONS]);
  tech.addRow(["Item No.", "", "Does Not Meet Requirement", "Meets Requirement", "Comment"]);
  tech.addRow(["1.0", "Describe your case management platform.", "", "", ""]);
  tech.addRow(["2.0", "Describe available client portal functionality.", "", "", ""]);
  tech.addRow(["3.0", "Describe cybersecurity certifications and controls.", "", "", ""]);

  const pricing = wb.addWorksheet(UCLA_TABS.pricing);
  pricing.addRow([UCLA_TABS.pricing]);
  pricing.addRow(["Instructions: Using the pricing template below, the vendor should provide the fee structure for each key service."]);
  pricing.addRow(["", "SERVICE", "Fee Structure & Rate", "COMMENT"]);
  pricing.addRow(["1.0", "Recovery based pricing for commercial payer disputes", "", ""]);
  pricing.addRow(["2.0", "Recovery based pricing for underpayment recoveries", "", ""]);
  pricing.addRow(["3.0", "Court costs and filing fees", "", ""]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
