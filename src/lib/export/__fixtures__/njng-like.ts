import JSZip from "jszip";

/**
 * A made-up workbook with the traps of a real utility's requirements appendix (D-451): a merged
 * title, merged section rows, item numbers that start again in each section, a row that continues
 * the item above, three X columns with doubled and overlapping drop-down lists, fixed row heights,
 * a cell that does not wrap, SharePoint metadata and printer settings. Written part by part, so a
 * test knows every byte that went in. No buyer's words are in it.
 */

const NS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"`;
const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n`;

export const STRINGS = [
  "Sample Utility - Business Requirements", // 0
  "Item", // 1
  "Area", // 2
  "Requirement", // 3
  "YES (PARTIAL)", // 4
  "YES (FULLY)", // 5
  "NO", // 6
  "COMMENTS / EVIDENCE", // 7
  "General", // 8
  "Sign-on", // 9
  "The application should support single sign-on.", // 10
  "Access", // 11
  "The application should provide role-based access control.", // 12
  "Collection Services", // 13
  "Placement", // 14
  "The system should accept new accounts every day.", // 15
  "The system should keep these statuses: New, Active, Closed.", // 16
  "Reports", // 17
  "The system should export reports to Excel.", // 18
  "Sample Utility - Technical Requirements", // 19
  "Detailed Requirement", // 20
  "ADDITIONAL COST", // 21
  "Architecture", // 22
  "Solution architecture", // 23
  "Describe the logical and physical architecture of the solution.", // 24
  "Deployment model", // 25
  "Identify the supported hosting options and who runs each.", // 26
  "Settlement", // 27
  "The system should support settlements within set limits.", // 28
];

const sst = () =>
  `${HEAD}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${STRINGS.length}" uniqueCount="${STRINGS.length}">${STRINGS.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`;

const s = (ref: string, i: number, style = 3) => `<c r="${ref}" s="${style}" t="s"><v>${i}</v></c>`;
const n = (ref: string, v: number) => `<c r="${ref}" s="3"><v>${v}</v></c>`;
const e = (ref: string, style: number) => `<c r="${ref}" s="${style}"/>`;

/** Business: answer column G, style 1, which does not wrap. G9 has no cell at all, and row 11 has none either. */
const business = () =>
  `${HEAD}<worksheet ${NS}><dimension ref="A1:G13"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15" x14ac:dyDescent="0.25"/><cols><col min="3" max="3" width="80" customWidth="1"/><col min="7" max="7" width="20.7109375" customWidth="1"/></cols><sheetData>` +
  `<row r="1" spans="1:7">${s("A1", 0)}</row>` +
  `<row r="2" spans="1:7">${s("A2", 1)}${s("B2", 2)}${s("C2", 3)}${s("D2", 4)}${s("E2", 5)}${s("F2", 6)}${s("G2", 7)}</row>` +
  `<row r="3" spans="1:7">${s("A3", 8)}</row>` +
  `<row r="4" spans="1:7">${n("A4", 1)}${s("B4", 9)}${s("C4", 10)}${e("D4", 1)}${e("E4", 1)}${e("F4", 1)}${e("G4", 1)}</row>` +
  `<row r="5" spans="1:7">${n("A5", 2)}${s("B5", 11)}${s("C5", 12)}${e("D5", 1)}${e("E5", 1)}${e("F5", 1)}${e("G5", 1)}</row>` +
  `<row r="6" spans="1:7">${s("A6", 13)}</row>` +
  `<row r="7" spans="1:7">${n("A7", 1)}${s("B7", 14)}${s("C7", 15)}${e("D7", 1)}${e("E7", 1)}${e("F7", 1)}${e("G7", 1)}</row>` +
  `<row r="8" spans="1:7">${n("A8", 2)}${s("B8", 14)}${s("C8", 16)}${e("D8", 1)}</row>` +
  `<row r="9" spans="1:7">${n("A9", 3)}${s("B9", 17)}${s("C9", 18)}</row>` +
  `<row r="10" spans="1:7">${s("C10", 16)}</row>` +
  `<row r="12" spans="1:7">${n("A12", 4)}${s("B12", 27)}${s("C12", 28)}${e("G12", 1)}</row>` +
  `<row r="13" spans="1:7">${e("G13", 1)}</row>` +
  `</sheetData><mergeCells count="4"><mergeCell ref="A1:G1"/><mergeCell ref="A3:C3"/><mergeCell ref="A6:C6"/><mergeCell ref="G12:G13"/></mergeCells><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup orientation="landscape" r:id="rId1"/></worksheet>`;

/** Technical: answer column I, style 2, which wraps; fixed row heights; two drop-down lists that overlap; a formula in J3. */
const technical = () =>
  `${HEAD}<worksheet ${NS}><dimension ref="A1:J4"/><sheetFormatPr defaultRowHeight="15" x14ac:dyDescent="0.25"/><sheetData>` +
  `<row r="1" spans="1:9">${s("A1", 19)}</row>` +
  `<row r="2" spans="1:9">${s("A2", 1)}${s("B2", 2)}${s("C2", 3)}${s("D2", 20)}${s("E2", 4)}${s("F2", 5)}${s("G2", 6)}${s("H2", 21)}${s("I2", 7)}</row>` +
  `<row r="3" spans="1:10" ht="105" customHeight="1">${n("A3", 1)}${s("B3", 22)}${s("C3", 23)}${s("D3", 24)}${e("E3", 1)}${e("F3", 1)}${e("G3", 1)}${e("H3", 1)}${e("I3", 2)}<c r="J3" s="3"><f>1+1</f><v>2</v></c></row>` +
  `<row r="4" spans="1:9" ht="105" customHeight="1">${n("A4", 2)}${s("B4", 22)}${s("C4", 25)}${s("D4", 26)}${e("E4", 1)}${e("F4", 1)}${e("G4", 1)}${e("H4", 1)}${e("I4", 2)}</row>` +
  `</sheetData><mergeCells count="1"><mergeCell ref="A1:I1"/></mergeCells>` +
  `<dataValidations count="2"><dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" promptTitle="Vendor response" prompt="Select X in exactly one of the three compliance columns." sqref="E3:G4"><formula1>"X"</formula1></dataValidation><dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="E4:G4"><formula1>"X"</formula1></dataValidation></dataValidations>` +
  `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup orientation="landscape" r:id="rId1"/></worksheet>`;

/** Format 0 default; 1 top-aligned, no wrap; 2 top-aligned and wrapping; 3 plain text. */
export const STYLES =
  `${HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac">` +
  `<fonts count="2" x14ac:knownFonts="1"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font><font><b/><sz val="11"/><name val="Arial"/><family val="2"/></font></fonts>` +
  `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFECF4FE"/><bgColor indexed="64"/></patternFill></fill></fills>` +
  `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color indexed="64"/></left><right style="thin"><color indexed="64"/></right><top style="thin"><color indexed="64"/></top><bottom style="thin"><color indexed="64"/></bottom><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/></cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font></dxf></dxfs><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;

const PRINTER = Buffer.from([0x50, 0x52, 0x4e, 0x54, 0x00, 0x01, 0x02, 0x03, 0xfe, 0xff]);

/** The workbook as bytes, and the bytes of every part, by name, as written. */
export async function njngLikeWorkbook(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/><Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>`,
  );
  zip.file("docProps/core.xml", `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Sample Utility</dc:creator></cp:coreProperties>`);
  zip.file("docProps/app.xml", `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>`);
  zip.file("docProps/custom.xml", `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="ContentTypeId"><vt:lpwstr>0x0101000000000000000000000000000000</vt:lpwstr></property></Properties>`);
  zip.file("customXml/item1.xml", `${HEAD}<p:properties xmlns:p="http://schemas.microsoft.com/office/2006/metadata/properties"><documentManagement/></p:properties>`);
  zip.file("customXml/itemProps1.xml", `${HEAD}<ds:datastoreItem ds:itemID="{00000000-0000-0000-0000-000000000001}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`);
  zip.file("customXml/_rels/item1.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>`);
  zip.file(
    "xl/workbook.xml",
    `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="12300"/></bookViews><sheets><sheet name="Business Requirements" sheetId="1" r:id="rId1"/><sheet name="Technical Requirements" sheetId="2" r:id="rId2"/></sheets><calcPr calcId="191029"/></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>`,
  );
  zip.file("xl/styles.xml", STYLES);
  zip.file("xl/sharedStrings.xml", sst());
  zip.file("xl/worksheets/sheet1.xml", business());
  zip.file("xl/worksheets/sheet2.xml", technical());
  for (const i of [1, 2]) {
    zip.file(`xl/worksheets/_rels/sheet${i}.xml.rels`, `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings" Target="../printerSettings/printerSettings${i}.bin"/></Relationships>`);
    zip.file(`xl/printerSettings/printerSettings${i}.bin`, PRINTER);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** Every part's uncompressed bytes, by name. */
export async function partsOf(file: Buffer): Promise<Map<string, Buffer>> {
  const zip = await JSZip.loadAsync(file);
  const out = new Map<string, Buffer>();
  for (const name of Object.keys(zip.files).sort()) if (!zip.files[name].dir) out.set(name, await zip.files[name].async("nodebuffer"));
  return out;
}
