import ExcelJS from "exceljs";

/**
 * A questionnaire, with invented words, whose mark is one cell with a dropdown list (D-593): a scorecard
 * over the header that counts each list word, then "ID | Requirement Description | Compliance Code |
 * Vendor Comments / Narrative Response". The Answers tab's list is typed in the rule; the Services tab's
 * list sits on a hidden sheet, as many buyers keep it.
 */
export const COMPLIANCE_LIST = {
  answers: "Vendor Answers",
  services: "Service Answers",
  lists: "Lists",
  words: ["Fully Compliant", "Partially Compliant", "Non-Compliant"],
} as const;

function tab(wb: ExcelJS.Workbook, name: string, formula: string) {
  const ws = wb.addWorksheet(name);
  ws.addRow(["QUESTIONS AND ANSWERS - SCORECARD"]);
  ws.addRow(["Total Reqs", ...COMPLIANCE_LIST.words, "Compliance Rate"]);
  ws.addRow([3, ...COMPLIANCE_LIST.words.map((w) => ({ formula: `COUNTIF(C7:C9,"${w}")` })), { formula: "IFERROR(B3/A3,0)" }]);
  ws.addRow([]);
  ws.addRow(["ID", "Requirement Description", "Compliance Code", "Vendor Comments / Narrative Response"]);
  ws.addRow(["00. General", "General information about the vendor"]);
  ws.addRow(["0.01", "Confirm that you have read the terms of this request.", "", ""]);
  ws.addRow(["0.02", "Give the legal name of your company.", "", ""]);
  ws.addRow(["0.03", "Describe how you keep the data of patients safe.", "", ""]);
  for (const row of [7, 8, 9]) ws.getCell(`C${row}`).dataValidation = { type: "list", allowBlank: true, formulae: [formula] };
  return ws;
}

export async function complianceListWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  tab(wb, COMPLIANCE_LIST.answers, `"${COMPLIANCE_LIST.words.join(",")}"`);
  tab(wb, COMPLIANCE_LIST.services, `${COMPLIANCE_LIST.lists}!$A$1:$A$3`);
  const lists = wb.addWorksheet(COMPLIANCE_LIST.lists, { state: "hidden" });
  for (const w of COMPLIANCE_LIST.words) lists.addRow([w]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
