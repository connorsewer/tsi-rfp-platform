import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
