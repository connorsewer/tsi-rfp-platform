import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import ExcelJS from "exceljs";
import { afterAll, describe, expect, it } from "vitest";
import { questionnaireLayoutForFile } from "@/lib/ingest/text/xlsx";
import { CELL_MAX_CHARACTERS, CellWriteError, cellWords, writeCells, type CellWrite } from "./xlsx-cells";
import { njngLikeWorkbook, partsOf, STYLES } from "./__fixtures__/njng-like";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const SHEETS = ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsi-cells-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const WRITES: CellWrite[] = [
  { sheet: "Business Requirements", cell: "G4", text: "Yes. TSI supports single sign-on with SAML 2.0 & OpenID Connect <for every user>." },
  { sheet: "Business Requirements", cell: "G5", text: "Roles are set per team.\r\nEach role sees only its accounts." },
  { sheet: "Business Requirements", cell: "G7", text: "New accounts load\u0007 every night\u0000." },
  { sheet: "Business Requirements", cell: "G8", text: "  Statuses are kept with their dates.  " },
  { sheet: "Business Requirements", cell: "G9", text: "Reports export to Excel and CSV." },
  { sheet: "Business Requirements", cell: "G12", text: "Settlements follow the limits NJ sets." },
  { sheet: "Technical Requirements", cell: "I3", text: "A hosted service in two US regions." },
  { sheet: "Technical Requirements", cell: "I4", text: "Hosted by TSI." },
];

function sheetDoc(xml: Buffer): Document {
  return new DOMParser().parseFromString(xml.toString("utf8"), "text/xml");
}

function cellsOf(doc: Document, rowNumber: number): Element[] {
  const row = Array.from(doc.getElementsByTagNameNS(MAIN, "row")).find((r) => r.getAttribute("r") === String(rowNumber));
  return row ? Array.from(row.getElementsByTagNameNS(MAIN, "c")) : [];
}

const colOf = (ref: string) => [...ref.replace(/\d+$/, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

describe("the synthetic workbook reads like the real one", () => {
  it("finds the comment column as the answer cell, skips section rows and the continuation row", async () => {
    const file = path.join(tmp, "read.xlsx");
    fs.writeFileSync(file, await njngLikeWorkbook());
    const layouts = await questionnaireLayoutForFile(file);
    expect(layouts.map((l) => [l.sheet, l.question_column_letter, l.answer_column_letter, l.question_rows.join(",")])).toEqual([
      ["Business Requirements", "C", "G", "4,5,7,8,9,12"],
      ["Technical Requirements", "D", "I", "3,4"],
    ]);
  });
});

describe("writeCells (D-451)", () => {
  it("writes only the answer cells: every other part keeps its bytes, and styles.xml only gains wrapping copies", async () => {
    const original = await njngLikeWorkbook();
    const { file: filled } = await writeCells(original, WRITES);
    const before = await partsOf(original);
    const after = await partsOf(filled);

    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [name, bytes] of before) {
      if (SHEETS.includes(name) || name === "xl/styles.xml") continue;
      expect(after.get(name)!.equals(bytes), `${name} changed`).toBe(true);
    }

    // styles.xml: the same text, except one appended xf per source format (1, and 0 for the new cell G9) and the cellXfs count.
    const styles = after.get("xl/styles.xml")!.toString("utf8");
    const wrapped1 = '<xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>';
    const wrapped0 = '<xf applyAlignment="1" numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment wrapText="1"/></xf>';
    expect(styles).toBe(STYLES.replace('<cellXfs count="4">', '<cellXfs count="6">').replace("</cellXfs>", `${wrapped1}${wrapped0}</cellXfs>`));

    // Business answers point at the new formats 4 (and 5 for the new cells G8 and G9); Technical's wrap already, so they keep format 2.
    const business = sheetDoc(after.get(SHEETS[0])!);
    const technical = sheetDoc(after.get(SHEETS[1])!);
    const cell = (doc: Document, ref: string) => Array.from(doc.getElementsByTagNameNS(MAIN, "c")).find((c) => c.getAttribute("r") === ref)!;
    for (const ref of ["G4", "G5", "G7", "G8", "G9", "G12"]) expect(cell(business, ref).getAttribute("s"), ref).toBe(ref === "G8" || ref === "G9" ? "5" : "4");
    for (const ref of ["I3", "I4"]) expect(cell(technical, ref).getAttribute("s")).toBe("2");
    // A cell next to an answer keeps its own format.
    expect(cell(business, "F4").getAttribute("s")).toBe("1");
  });

  it("writes inline strings, escaped, without the characters XML refuses, with line breaks kept", async () => {
    const after = await partsOf((await writeCells(await njngLikeWorkbook(), WRITES)).file);
    const raw = after.get(SHEETS[0])!.toString("utf8");
    expect(raw).toContain('<c r="G4" s="4" t="inlineStr"><is><t xml:space="preserve">Yes. TSI supports single sign-on with SAML 2.0 &amp; OpenID Connect &lt;for every user&gt;.</t></is></c>');
    expect(raw).not.toMatch(/[\u0000\u0007]/);
    const doc = sheetDoc(after.get(SHEETS[0])!);
    const text = (ref: string) => Array.from(doc.getElementsByTagNameNS(MAIN, "c")).find((c) => c.getAttribute("r") === ref)!.getElementsByTagNameNS(MAIN, "t")[0].textContent;
    expect(text("G5")).toBe("Roles are set per team.\nEach role sees only its accounts.");
    expect(text("G7")).toBe("New accounts load every night.");
    expect(text("G8")).toBe("  Statuses are kept with their dates.  ");
  });

  it("puts a missing cell in column order and keeps the row's spans true", async () => {
    const after = await partsOf((await writeCells(await njngLikeWorkbook(), WRITES)).file);
    for (const sheet of SHEETS) {
      const doc = sheetDoc(after.get(sheet)!);
      for (const row of Array.from(doc.getElementsByTagNameNS(MAIN, "row"))) {
        const cols = Array.from(row.getElementsByTagNameNS(MAIN, "c")).map((c) => colOf(c.getAttribute("r")!));
        expect(cols, `${sheet} row ${row.getAttribute("r")}`).toEqual([...cols].sort((a, b) => a - b));
      }
    }
    const business = sheetDoc(after.get(SHEETS[0])!);
    expect(cellsOf(business, 9).map((c) => c.getAttribute("r"))).toEqual(["A9", "B9", "C9", "G9"]);
  });

  it("leaves the drop-down lists, merges, row heights and printer links as they were", async () => {
    const { file: filled } = await writeCells(await njngLikeWorkbook(), WRITES);
    const after = await partsOf(filled);
    const technical = after.get(SHEETS[1])!.toString("utf8");
    expect(technical).toContain('<dataValidations count="2">');
    expect(technical.match(/sqref="[^"]+"/g)).toEqual(['sqref="E3:G4"', 'sqref="E4:G4"']);
    expect(technical).toContain('<row r="3" spans="1:10" ht="105" customHeight="1">');
    expect(technical).toContain('<c r="J3" s="3"><f>1+1</f><v>2</v></c>');
    const business = after.get(SHEETS[0])!.toString("utf8");
    expect(business).toContain('<mergeCells count="4"><mergeCell ref="A1:G1"/><mergeCell ref="A3:C3"/><mergeCell ref="A6:C6"/><mergeCell ref="G12:G13"/></mergeCells>');
    expect(business).toContain('<pageSetup orientation="landscape" r:id="rId1"/>');
    expect(business.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')).toBe(true);
  });

  it("gives a file every part of which still parses, and that a spreadsheet reader opens with the answers in place", async () => {
    const { file: filled } = await writeCells(await njngLikeWorkbook(), WRITES);
    for (const [name, bytes] of await partsOf(filled)) {
      if (!name.endsWith(".xml") && !name.endsWith(".rels")) continue;
      const errors: string[] = [];
      new DOMParser({ errorHandler: { warning: () => {}, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(bytes.toString("utf8"), "text/xml");
      expect(errors, name).toEqual([]);
    }
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(filled as unknown as ArrayBuffer);
    expect(book.getWorksheet("Business Requirements")!.getCell("G9").value).toBe("Reports export to Excel and CSV.");
    expect(book.getWorksheet("Business Requirements")!.getCell("G4").alignment?.wrapText).toBe(true);
    expect(book.getWorksheet("Technical Requirements")!.getCell("I4").value).toBe("Hosted by TSI.");
  });

  it("refuses, before writing anything, a sheet the file lacks", async () => {
    const original = await njngLikeWorkbook();
    await expect(writeCells(original, [{ sheet: "Pricing", cell: "A1", text: "x" }])).rejects.toThrow(CellWriteError);
    await expect(writeCells(original, [{ sheet: "Business Requirements", cell: "G4", text: "a".repeat(CELL_MAX_CHARACTERS) }])).resolves.toHaveProperty("file");
  });

  it("leaves out a cell inside a merge, on a formula or too long, says why, and writes every other answer (D-606)", async () => {
    const out = await writeCells(await njngLikeWorkbook(), [
      { sheet: "Business Requirements", cell: "G12", text: "Kept." },
      { sheet: "Business Requirements", cell: "G13", text: "Yes" },
      { sheet: "Technical Requirements", cell: "J3", text: "No" },
      { sheet: "Business Requirements", cell: "G4", text: "a".repeat(CELL_MAX_CHARACTERS + 1) },
    ]);
    expect(out.skipped.map((k) => `${k.cell}: ${k.reason}`)).toEqual([
      "G13: It is inside merged cells that start at G12.",
      "G4: It has 32,768 characters, and an Excel cell holds 32,767.",
      "J3: It holds a formula.",
    ]);
    const raw = (await partsOf(out.file)).get(SHEETS[0])!.toString("utf8");
    expect(raw).toContain(">Kept.</t>");
    expect(raw).toContain('<row r="13" spans="1:7"><c r="G13" s="1"/></row>');
  });

  it("marks a too-long answer as too long, even in the first cell of a merge (D-606)", async () => {
    const out = await writeCells(await njngLikeWorkbook(), [
      { sheet: "Business Requirements", cell: "G12", text: "a".repeat(CELL_MAX_CHARACTERS + 1) },
      { sheet: "Business Requirements", cell: "G13", text: "Yes" },
    ]);
    expect(out.skipped.map((k) => `${k.cell}: ${k.too_long ?? false}`)).toEqual(["G12: true", "G13: false"]);
  });

  it("adds no format when the answer cell already wraps", async () => {
    const after = await partsOf((await writeCells(await njngLikeWorkbook(), [{ sheet: "Technical Requirements", cell: "I3", text: "Wraps already." }])).file);
    expect(after.get("xl/styles.xml")!.toString("utf8")).toBe(STYLES);
  });

  it("reuses one wrapping copy per source format", async () => {
    const styles = (await partsOf((await writeCells(await njngLikeWorkbook(), WRITES)).file)).get("xl/styles.xml")!.toString("utf8");
    expect(styles.match(/<xf /g)!.length).toBe(1 + 4 + 2);
  });
});

describe("writeCells: new cells, unnumbered rows", () => {
  it("gives a new cell its column's format before adding wrapping", async () => {
    // Business column G has no style; give it format 1 and write a cell that does not exist yet (G9).
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(await njngLikeWorkbook());
    const xml = (await zip.file(SHEETS[0])!.async("string")).replace('<col min="7" max="7" width="20.7109375" customWidth="1"/>', '<col min="7" max="7" width="20.7109375" style="2" customWidth="1"/>');
    zip.file(SHEETS[0], xml);
    const book = await zip.generateAsync({ type: "nodebuffer" });
    const raw = (await partsOf((await writeCells(book, [{ sheet: "Business Requirements", cell: "G9", text: "New." }])).file)).get(SHEETS[0])!.toString("utf8");
    // Format 2 already wraps, so it is used as it is.
    expect(raw).toContain('<c r="G9" s="2" t="inlineStr">');
  });

  it("refuses a sheet whose rows carry no addresses", async () => {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(await njngLikeWorkbook());
    zip.file(SHEETS[1], (await zip.file(SHEETS[1])!.async("string")).replace('<row r="1" spans="1:9">', '<row spans="1:9">'));
    const book = await zip.generateAsync({ type: "nodebuffer" });
    await expect(writeCells(book, [{ sheet: "Technical Requirements", cell: "I3", text: "x" }])).rejects.toThrow(/without their addresses/);
  });
});

describe("cellWords", () => {
  it("keeps tabs and line breaks and drops the rest of the control characters and lone surrogates", () => {
    expect(cellWords("a\tb\r\nc\rd\u000be\u0001f\ud800g")).toBe("a\tb\nc\nd" + "efg");
  });
});
