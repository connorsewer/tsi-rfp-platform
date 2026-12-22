import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterAll, describe, expect, it } from "vitest";
import { pdfReader } from "./pdf";
import { misplacedRuns, passagesFromPdfRuns, type PdfPageRuns } from "./pdf-layout";
import type { PageRules } from "./pdf-tables";
import { buildPdf } from "./scan-fixtures";
import { tablesOf } from "./tables";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "passages-tables-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

type Word = [str: string, x: number, y: number];

/** A page with its words and its lines. */
function page(n: number, words: Word[], rules?: PageRules): PdfPageRuns {
  return { page: n, width: 612, height: 792, runs: words.map(([str, x, y], i) => ({ i, str, x, y, w: str.length * 4.5, size: 9, bold: false, upright: true, font: "Arial" })), ...(rules ? { rules } : {}) };
}

/** Every border of a table with these column and row edges. */
const ruled = (xs: number[], ys: number[]): PageRules => ({
  h: ys.map((y) => [xs[0], xs[xs.length - 1], y]),
  v: xs.map((x) => [ys[ys.length - 1], ys[0], x]),
});

/** The tables of the pages, and the promise that no word is lost or read twice. */
function read(pages: PdfPageRuns[]) {
  const passages = passagesFromPdfRuns(pages);
  expect(misplacedRuns(pages, passages)).toBe(0);
  return { passages, tables: tablesOf(passages) };
}

const KPI_COLUMNS = [72, 172, 262, 352, 442, 540];
const KPI_HEADER: Word[] = [
  ["KPI Name", 80, 640], ["Description", 180, 640], ["Target", 270, 646], ["Performance", 270, 635], ["Actual", 360, 646], ["Performance", 360, 635], ["Reporting", 450, 646], ["Period", 450, 635],
];

describe("a PDF's drawn tables, whole (D-651)", () => {
  it("reads a fill-in table with every column name whole and its blank rows counted", () => {
    const { passages, tables } = read([page(1, [["Table 1-5: KPI Comparison Template", 72, 680], ...KPI_HEADER, ["Describe your approach.", 72, 500]], ruled(KPI_COLUMNS, [660, 625, 605, 585, 565]))]);
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({ caption: "Table 1-5: KPI Comparison Template", header_rows: 1 });
    expect(tables[0].rows).toEqual([["KPI Name", "Description", "Target Performance", "Actual Performance", "Reporting Period"], ...Array(3).fill(["", "", "", "", ""])]);
    expect(passages.map((p) => p.shape)).toEqual(["paragraph", "table_row", "paragraph"]);
  });

  it("reads the borders out of a real PDF, drawn as lines or as thin filled boxes", async () => {
    const lines = [100, 250, 400].map((x) => `${x} 600 m ${x} 680 l S`).join(" ") + " " + [600, 640, 680].map((y) => `100 ${y} m 400 ${y} l S`).join(" ");
    const boxes = [100, 250, 400].map((x) => `${x} 600 0.5 80 re f`).join(" ") + " " + [600, 640, 680].map((y) => `100 ${y} 300 0.5 re f`).join(" ");
    const words = "BT /F1 9 Tf 105 660 Td (KPI) Tj 150 0 Td (Target) Tj ET";
    // The lines are drawn at half size inside a scaled part of the page, as many producers do.
    for (const draw of [`${lines} ${words}`, `${boxes} ${words}`, `q 0.5 0 0 0.5 0 0 cm ${lines.replace(/\d+/g, (n) => String(Number(n) * 2))} Q ${words}`]) {
      const file = path.join(dir, "table.pdf");
      fs.writeFileSync(file, buildPdf([{ text: { str: "Table 2: Targets", y: 700 }, draw }]));
      const [table] = tablesOf((await pdfReader({ scans: false }).read(file)).passages);
      expect(table?.rows).toEqual([["KPI", "Target"], ["", ""]]);
    }
  });

  it("places a table drawn as a picture of another page, and takes no form field's box for a table", async () => {
    const inner = await PDFDocument.create();
    const source = inner.addPage([612, 792]);
    for (const x of [100, 250, 400]) source.drawLine({ start: { x, y: 600 }, end: { x, y: 680 } });
    for (const y of [600, 640, 680]) source.drawLine({ start: { x: 100, y }, end: { x: 400, y } });
    source.drawText("KPI", { x: 105, y: 655, size: 9 });
    source.drawText("Target", { x: 255, y: 655, size: 9 });
    const outer = await PDFDocument.create();
    const [picture] = await outer.embedPages([source], [{ left: 90, bottom: 590, right: 410, top: 690 }]);
    const pg = outer.addPage([612, 792]);
    pg.drawPage(picture, { x: 60, y: 300 });
    pg.drawText("Sign here and send.", { x: 20, y: 40, size: 9 });
    pg.drawText("Thank you.", { x: 240, y: 40, size: 9 });
    const form = outer.getForm();
    form.createTextField("a").addToPage(pg, { x: 60, y: 500, width: 400, height: 60, borderWidth: 1 });
    form.createTextField("b").addToPage(pg, { x: 60, y: 600, width: 200, height: 100, borderWidth: 1 });
    const file = path.join(dir, "picture.pdf");
    fs.writeFileSync(file, await outer.save());
    expect(tablesOf((await pdfReader({ scans: false }).read(file)).passages).map((t) => t.rows)).toEqual([[["KPI", "Target"], ["", ""]]]);
  });

  it("puts merged cells in their columns", () => {
    const rules: PageRules = {
      h: [[72, 372, 660], [72, 372, 640], [172, 372, 620], [72, 372, 600]],
      v: [[600, 660, 72], [600, 640, 172], [600, 640, 272], [600, 660, 372]],
    };
    const { tables } = read([page(1, [["Training modules in use at every site", 120, 647], ["Basics", 80, 617], ["Overview", 180, 627], ["Two hours", 280, 607]], rules)]);
    expect(tables[0].rows).toEqual([["Training modules in use at every site", "", ""], ["Basics", "Overview", ""], ["", "", "Two hours"]]);
    expect(tables[0].merges).toEqual([
      { row: 0, col: 0, across: 3, down: 1 },
      { row: 1, col: 0, across: 1, down: 2 },
    ]);
  });

  it("reads a row's cells apart when only the header row has lines between its columns", () => {
    const rules: PageRules = { h: [[72, 372, 660], [72, 372, 640], [72, 372, 620]], v: [[620, 660, 72], [640, 660, 222], [620, 660, 372]] };
    const { tables } = read([page(1, [["Account type", 80, 647], ["Fee", 230, 647], ["Past due", 80, 627], ["22%", 230, 627]], rules)]);
    expect(tables[0].rows).toEqual([["Account type", "Fee"], ["Past due", "22%"]]);
  });

  describe("over a page break", () => {
    const xs = [72, 222, 372];
    it("is one table, with the header printed again left out and a split row joined", () => {
      const { passages, tables } = read([
        page(1, [["Measure", 80, 127], ["Target", 230, 127], ["Speed", 80, 107], ["Answer in 90", 230, 107], ["seconds or", 230, 97]], ruled(xs, [140, 120, 75])),
        page(2, [["Measure", 80, 707], ["Target", 230, 707], ["less", 230, 687], ["Quality", 80, 667]], ruled(xs, [720, 700, 680, 660, 640])),
      ]);
      expect(tables).toHaveLength(1);
      expect(tables[0].rows).toEqual([["Measure", "Target"], ["Speed", "Answer in 90 seconds or less"], ["Quality", ""], ["", ""]]);
      expect(passages.filter((p) => p.style.table?.repeat)).toHaveLength(1);
      expect(passages.find((p) => p.text.startsWith("Speed"))).toMatchObject({ page: 1, page_end: 2 });
    });

    it("is two tables when the second is the next copy of a form, or had room on the page before", () => {
      const form = (name: string, top: number): Word[] => [["Name", 80, top - 13], [name, 230, top - 13], ["Role", 80, top - 33], ["Lead", 230, top - 33]];
      expect(read([page(1, form("First person", 115), ruled(xs, [115, 95, 75])), page(2, form("Second person", 720), ruled(xs, [720, 700, 680]))]).tables).toHaveLength(2);
      const two = read([page(1, [["Measure", 80, 507], ["Target", 230, 507]], ruled(xs, [520, 500, 480])), page(2, [["Site", 80, 707], ["Hours", 230, 707]], ruled(xs, [720, 700, 680]))]);
      expect(two.tables).toHaveLength(2);
    });
  });

  describe("over a page break, in the ways real files do it", () => {
    const xs = [72, 172, 540];
    const item = (n: number, y: number, end = "of it."): Word[] => [[`${n}. The contractor shall keep a full record of every call and`, 180, y], ["give it to the agency within one day when it is asked for it.", 180, y - 11], [`This holds for calls, chats and letters on every account ${end}`, 180, y - 22]];

    it("keeps a long list in one row, and joins the item the page cuts", () => {
      const first = page(1, [["Records", 80, 185], ...item(1, 185), ...item(2, 151), ...item(3, 117, "that is open or")], ruled(xs, [200, 75]));
      const cut = read([first, page(2, [["closed in the year.", 180, 705], ["Reports", 80, 685], ["Monthly", 180, 685]], ruled(xs, [720, 700, 680]))]);
      expect(cut.tables.map((t) => t.rows.map((r) => r[0]))).toEqual([["Records", "Reports"]]);
      expect(cut.passages.find((p) => p.label === "3")!.text).toMatch(/that is open or closed in the year\.$/);
      const next = read([page(1, [["Records", 80, 185], ...item(1, 185), ...item(2, 151), ...item(3, 117)], ruled(xs, [200, 75])), page(2, item(4, 705), ruled(xs, [720, 670, 650]))]);
      expect(next.tables[0].rows.map((r) => r[0])).toEqual(["Records", ""]);
      expect(next.passages.filter((p) => p.shape === "list_item").map((p) => [p.label, p.style.table!.row])).toEqual([["1", 1], ["2", 1], ["3", 1], ["4", 1]]);
    });

    it("goes on when only the header is printed again over blank rows, or its title says it is continued", () => {
      const head = (y: number): Word[] => [["Measure", 80, y], ["Target", 180, y]];
      const blank = read([page(1, head(127), ruled(xs, [140, 120, 100, 75])), page(2, head(707), ruled(xs, [720, 700, 680, 660]))]);
      expect(blank.tables.map((t) => t.rows.length)).toEqual([5]);
      const titled = read([page(1, [["Table 3: Targets", 72, 150], ...head(127), ["Speed", 80, 107]], ruled(xs, [140, 120, 75])), page(2, [["Table 3: Targets (continued)", 72, 730], ...head(707), ["Quality", 80, 687]], ruled(xs, [720, 700, 680]))]);
      expect(titled.tables.map((t) => t.rows.map((r) => r[0]))).toEqual([["Measure", "Speed", "Quality"]]);
    });

    it("knows the table's header at the very top of every page from the page's own header", () => {
      const pages = [1, 2, 3].map((n) => page(n, [["Measure", 80, 742], ["Target", 180, 742], [`Row ${n}`, 80, 407]], ruled(xs, [755, 735, 75])));
      expect(read(pages).tables.map((t) => t.rows.map((r) => r[0]))).toEqual([["Measure", "Row 1", "Row 2", "Row 3"]]);
    });
  });

  it("keeps a small table inside a cell in that cell's column", () => {
    const small = Array.from({ length: 6 }, (_, k): Word[] => [[`Tier ${k + 1} for accounts of every kind that are placed`, 80, 640 - k * 12], [`${k + 20}% of what is paid in the month`, 330, 640 - k * 12]]).flat();
    const { tables } = read([page(1, [...small, ["See the fee note.", 505, 640]], ruled([72, 500, 540, 600], [660, 560, 540]))]);
    expect(tables[0].rows[0][0]).toContain("Tier 6 for accounts of every kind that are placed 25% of what is paid in the month");
    expect(tables[0].rows[0].slice(1)).toEqual(["See the fee note.", ""]);
  });

  it("keeps a blank cell in a row drawn with no line between its columns", () => {
    const rules: PageRules = { h: [660, 640, 620, 600, 580].map((y) => [72, 372, y]), v: [[580, 660, 72], [640, 660, 222], [580, 660, 372]] };
    const { tables } = read([page(1, [["Account type", 80, 647], ["Fee", 230, 647], ["Past due", 80, 627], ["22%", 230, 627], ["Legal", 80, 607]], rules)]);
    expect(tables[0]).toMatchObject({ rows: [["Account type", "Fee"], ["Past due", "22%"], ["Legal", ""], ["", ""]], merges: [] });
  });

  it("reads each paragraph on its own when a border runs around the page", () => {
    const body = [500, 440, 380].map((y): Word => ["The contractor shall answer every call within two minutes.", 72, y]);
    const { passages } = read([page(1, [["Agency", 72, 740], ["Page 1", 400, 740], ...body], { h: [[60, 560, 760], [60, 560, 730], [60, 560, 60]], v: [[60, 760, 60], [730, 760, 300], [60, 760, 560]] })]);
    expect(passages.filter((p) => p.text.startsWith("The contractor"))).toHaveLength(3);
  });

  it("does not read a page printed sideways as rows", () => {
    const pg = page(1, [["Measure", 80, 647], ["Target", 180, 647], ["Speed", 80, 627]], ruled([72, 172, 272], [660, 640, 620]));
    pg.runs = pg.runs.map((r) => ({ ...r, upright: false }));
    expect(read([pg]).tables).toEqual([]);
  });

  it("cuts a long list inside a cell into its items, each still in its row and column", () => {
    const item = (n: number, y: number): Word[] => [[`${n}. The contractor shall keep a full record of every call and`, 180, y], [`give it to the agency within one day when it is asked for it.`, 180, y - 11], [`This holds for calls, chats and letters on every account too.`, 180, y - 22]];
    const { passages, tables } = read([page(1, [["Records", 80, 640], ...item(1, 640), ...item(2, 606), ...item(3, 572), ["Reports", 80, 527], ["Monthly", 180, 527]], ruled([72, 172, 540], [660, 540, 520]))]);
    const items = passages.filter((p) => p.shape === "list_item");
    expect(items.map((p) => [p.label, p.style.table?.row, p.style.table?.at])).toEqual([["1", 1, [2]], ["2", 1, [2]], ["3", 1, [2]]]);
    expect(tables[0].rows[0][1].split("\n")).toHaveLength(3);
    expect(tables[0].rows[1]).toEqual(["Reports", "Monthly"]);
  });

  it("reads the page as before when the lines are not the words' borders", () => {
    const words: Word[] = [
      ["The bidder shall describe its approach to customer care across every site it runs.", 72, 647],
      ["It shall also name the people who lead that work and say how long they have done it.", 72, 635],
      ["Each answer has to be complete, since the agency will not ask for more information.", 72, 623],
    ];
    const plain = passagesFromPdfRuns([page(1, words)]);
    expect(read([page(1, words, ruled([72, 172, 272, 372], [660, 641, 629, 610]))]).passages).toEqual(plain);
    // A box around the text is not a table.
    expect(read([page(1, words, ruled([60, 560], [670, 600]))]).passages).toEqual(plain);
  });
});
