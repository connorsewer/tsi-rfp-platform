import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import os from "node:os";
import { Document, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import { makeDocxFixture } from "../__fixtures__/make";
import { extractDocxText, listHtmlToText } from "./docx";

const fixturePath = path.join(__dirname, "..", "__fixtures__", "sample-docx.docx");

describe("extractDocxText", () => {
  beforeAll(async () => {
    await makeDocxFixture(fixturePath);
  });
  afterAll(() => {
    fs.rmSync(fixturePath, { force: true });
  });

  it("turns paragraphs and a table into chunks with locators", async () => {
    const { chunks, method } = await extractDocxText(fixturePath);
    expect(method).toBe("mammoth");

    const paragraphs = chunks.filter((c) => c.locator_type === "paragraph");
    const tables = chunks.filter((c) => c.locator_type === "table");

    expect(paragraphs.some((p) => p.text.includes("first paragraph"))).toBe(true);
    expect(paragraphs.some((p) => p.text.includes("second paragraph"))).toBe(true);
    expect(paragraphs.some((p) => p.text.includes("closing paragraph"))).toBe(true);

    expect(tables).toHaveLength(1);
    expect(tables[0].locator_value).toBe("table 1");
    expect(tables[0].text).toContain("Header A | Header B");
    expect(tables[0].text).toContain("Row 1 A | Row 1 B");

    // Document order preserved: the closing paragraph comes after the table.
    const tableOrdinal = tables[0].ordinal;
    const closing = paragraphs.find((p) => p.text.includes("closing paragraph"))!;
    expect(closing.ordinal).toBeGreaterThan(tableOrdinal);
  });
});

describe("a table's cells for the library (D-638)", () => {
  it("keeps merged cells in their columns, across and down, and the reader's text as before", async () => {
    const cell = (text: string, span: { rowSpan?: number; columnSpan?: number } = {}) => new TableCell({ children: [new Paragraph(text)], ...span });
    const doc = new Document({
      sections: [
        {
          children: [
            new Table({
              rows: [
                new TableRow({ children: [cell("Area"), cell("Item"), cell("Value")] }),
                new TableRow({ children: [cell("Merged", { rowSpan: 2 }), cell("A"), cell("1")] }),
                new TableRow({ children: [cell("B"), cell("2")] }),
                new TableRow({ children: [cell("Wide", { columnSpan: 2 }), cell("3")] }),
              ],
            }),
          ],
        },
      ],
    });
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "merged-")), "merged.docx");
    fs.writeFileSync(file, await Packer.toBuffer(doc));
    const [withCells] = (await extractDocxText(file, { cells: true })).chunks;
    expect(withCells.table).toEqual({
      header: true,
      rows: [
        ["Area", "Item", "Value"],
        ["Merged", "A", "1"],
        ["", "B", "2"],
        ["Wide", "", "3"],
      ],
    });
    const [plain] = (await extractDocxText(file)).chunks;
    expect(plain).not.toHaveProperty("table");
    expect(plain.text).toBe(withCells.text);
  });
});

describe("listHtmlToText", () => {
  it("puts each list item on its own line, numbered or bulleted, nested items indented", () => {
    const html =
      "<ul><li>Collections System Requirements:<ul><li>Automation<ul><li>Ability to automate dunning letters and payment reminders</li><li>Workflow automation for collections queues</li></ul></li></ul></li></ul>";
    expect(listHtmlToText(html)).toBe(
      ["- Collections System Requirements:", "  - Automation", "    - Ability to automate dunning letters and payment reminders", "    - Workflow automation for collections queues"].join("\n"),
    );
  });

  it("numbers an ordered list the way Word shows it", () => {
    const html = "<ol><li><p>Bidder shall inform Berkley of any Sub-Contractors.</p></li><li>Proposals must be submitted electronically.</li></ol>";
    expect(listHtmlToText(html)).toBe("1. Bidder shall inform Berkley of any Sub-Contractors.\n2. Proposals must be submitted electronically.");
  });

  it("keeps the words of an item exactly, entities decoded", () => {
    expect(listHtmlToText("<ul><li>Proposed platform</li><li>Functional capabilities mapped to Berkley&#39;s requirements &amp; more</li></ul>")).toBe(
      "- Proposed platform\n- Functional capabilities mapped to Berkley's requirements & more",
    );
  });
});
