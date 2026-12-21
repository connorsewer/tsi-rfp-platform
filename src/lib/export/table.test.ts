import { describe, expect, it } from "vitest";
import { tableCsv, tableFile, tableMarkdown, type ExportTable } from "./table";

const t: ExportTable<"title" | "answer" | "used" | "owner"> = {
  file: "tsi-library-x-2026-11-12",
  title: "Library x",
  note: "2 entries, read 2026-11-12.",
  columns: [
    { key: "title", label: "Title" },
    { key: "answer", label: "Answer", long: true },
    { key: "used", label: "Used" },
    { key: "owner", label: "Owner" },
  ],
  rows: [
    { title: "Supplier | diversity", answer: "First paragraph, with a comma.\n\n# Not a heading\n\nThird.", used: 35, owner: null },
    { title: "=SUM(A1)", answer: "", used: 0, owner: "Lisa Reese" },
  ],
};

describe("tableCsv", () => {
  it("writes a BOM, the header, one line per row, and guards a formula", () => {
    const csv = tableCsv(t);
    expect(csv.startsWith("﻿Title,Answer,Used,Owner\r\n")).toBe(true);
    expect(csv.split("\r\n")).toHaveLength(4);
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain('"First paragraph, with a comma.');
  });
});

describe("tableMarkdown", () => {
  const md = tableMarkdown(t);
  it("heads each row with its first column and lists the short values", () => {
    expect(md).toContain("# Library x\n\n2 entries, read 2026-11-12.");
    expect(md).toContain("## Supplier \\| diversity");
    expect(md).toContain("- Used: 35");
    expect(md).not.toContain("- Owner: \n");
  });
  it("keeps a long value as paragraphs and never lets its text start a heading", () => {
    expect(md).toContain("**Answer**\n\nFirst paragraph, with a comma.\n\n\\# Not a heading\n\nThird.");
    expect(md.match(/^## /gm)).toHaveLength(2);
  });
  it("leaves out an empty long value", () => {
    const second = md.slice(md.indexOf("## =SUM"));
    expect(second).not.toContain("**Answer**");
    expect(second).toContain("- Owner: Lisa Reese");
  });
});

describe("tableFile", () => {
  it("names the file by format", () => {
    expect(tableFile(t, "csv").name).toBe("tsi-library-x-2026-11-12.csv");
    expect(tableFile(t, "md").type).toMatch(/^text\/markdown/);
  });
});
