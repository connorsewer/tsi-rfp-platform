import ExcelJS from "exceljs";
import JSZip from "jszip";

/**
 * A workbook shaped like a buyer system's questionnaire export (PECO, D-461), with made-up words:
 * - the visible sheet keeps a system id per row in a hidden column A, and one hidden row;
 * - a very hidden sheet, named backwards like the buyer's system names it, holds the dropdown lists, one list per column;
 * - a hidden copy of the questionnaire sheet;
 * - dropdowns four ways: a range on the lists sheet, a list typed in the rule, a defined name,
 *   and a range on the lists sheet that Excel writes in the sheet's x14 extension (which ExcelJS does not load).
 */
export const EXELON_SHEET = "1.Bidder Contact Information";

export async function exelonLikeWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const q = wb.addWorksheet(EXELON_SHEET);
  q.getColumn(1).hidden = true;
  q.getRow(2).values = ["1af8cfa9-0000-4000-8000-000000000001", "Questionnaire Name:", null, null, "Bidder Contact Information"];
  q.getRow(3).values = ["1634290040000001", "Questionnaire Type :", null, null, "Technical"];
  q.getRow(6).values = ["", "SECTION NAME", "QUESTION NUMBER", "QUESTION TITLE", "RESPONSE OPTIONS", "RESPONSE TO QUESTION"];
  q.getRow(7).values = ["8c219e37-0000-4000-8000-000000000007", "Profile", "1-1", "Is your supplier profile up to date?", "Select", ""];
  q.getRow(8).values = ["8c219e37-0000-4000-8000-000000000008", "Profile", "1-2", "Are you a small supplier?", "Select", ""];
  q.getRow(9).values = ["8c219e37-0000-4000-8000-000000000009", "Terms", "1-3", "Do you accept the terms?", "Select", ""];
  q.getRow(10).values = ["8c219e37-0000-4000-8000-000000000010", "Terms", "1-4", "Do you accept the payment method?", "Select", ""];
  q.getRow(11).values = ["", "Internal", "", "Buyer scoring note", "", ""];
  q.getRow(11).hidden = true;
  q.getCell("F7").dataValidation = { type: "list", allowBlank: true, formulae: ["atadateM!$A$1:$A$3"] };
  q.getCell("F8").dataValidation = { type: "list", allowBlank: true, formulae: ['"Yes,No,N/A"'] };
  q.getCell("F9").dataValidation = { type: "list", allowBlank: true, formulae: ["TermsChoices"] };

  const lists = wb.addWorksheet("atadateM", { state: "veryHidden" });
  lists.getRow(1).values = ["Select", "Select", "Select", "Select"];
  lists.getRow(2).values = ["Yes, the profile is up to date", "Yes, we are a small supplier", "We accept the terms", "We accept the payment method"];
  lists.getRow(3).values = ["No, we will update it", "No, we are not a small supplier", "We accept with exceptions", null];
  wb.definedNames.add("atadateM!$C$1:$C$3", "TermsChoices");

  const copy = wb.addWorksheet("eriannoitseuQ", { state: "hidden" });
  copy.getRow(4).values = ["Questionnaire Description:"];
  copy.getRow(6).values = ["SECTION NAME", "QUESTION NUMBER", "QUESTION TITLE"];

  const zip = await JSZip.loadAsync(Buffer.from(await wb.xlsx.writeBuffer()));
  // F10's list, the way Excel 2010 and later write a rule that points at another sheet.
  const part = "xl/worksheets/sheet1.xml";
  const xml = await zip.file(part)!.async("string");
  const x14 =
    '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">' +
    '<x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">' +
    '<x14:dataValidation type="list" allowBlank="1"><x14:formula1><xm:f>atadateM!$D$1:$D$3</xm:f></x14:formula1><xm:sqref>F10</xm:sqref></x14:dataValidation>' +
    "</x14:dataValidations></ext></extLst>";
  zip.file(part, xml.replace("</worksheet>", `${x14}</worksheet>`));
  return zip.generateAsync({ type: "nodebuffer" });
}
