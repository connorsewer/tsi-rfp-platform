import { describe, expect, it } from "vitest";
import { docToMd, mdToDoc, parseBlocks, plainText, rowsAsWords, tableAt, type PMNode } from "./rich";
import { fromRuns, readSpans, rowSlots, writeSpans } from "./table-spans";

// A training table: a title across the whole header row, and a module two rows tall.
const TRAINING = [
  "| New Hire Training Modules | < | < |",
  "|---|---|---|",
  "| Collection Fundamentals | Collections Overview | Overview of the industry |",
  "| ^ | Compliance | Federal collection laws |",
].join("\n");

describe("merged cells in stored tables (D-463)", () => {
  it("reads marks as merges with the covered cells empty, and writes them back the same", () => {
    const t = tableAt(TRAINING.split("\n"), 0)!.block;
    expect(t.rows).toEqual([
      ["New Hire Training Modules", "", ""],
      ["Collection Fundamentals", "Collections Overview", "Overview of the industry"],
      ["", "Compliance", "Federal collection laws"],
    ]);
    expect(t.merges).toEqual([
      { row: 0, col: 0, across: 3, down: 1 },
      { row: 1, col: 0, across: 1, down: 2 },
    ]);
    expect(docToMd(mdToDoc(TRAINING))).toBe(TRAINING);
  });

  it("never lets a mark reach a reader that wants words", () => {
    for (const words of [plainText(TRAINING), rowsAsWords(TRAINING), JSON.stringify(parseBlocks(TRAINING))]) {
      expect(words).not.toMatch(/(^|\|)\s*[<^]\s*(\||$)/m);
      expect(words).not.toContain('"<"');
      expect(words).not.toContain('"^"');
    }
  });

  it("keeps a writer's own lone < or ^ as words", () => {
    const md = "| a | b |\n| \\< | \\^ |";
    const t = tableAt(md.split("\n"), 0)!.block;
    expect(t.rows[1]).toEqual(["<", "^"]);
    expect(t.merges).toEqual([]);
    expect(docToMd(mdToDoc(md))).toBe(md);
  });

  it("reads a lone ^ under a body row as a merge mark, not a ditto: such old cells are escaped before this reader ships", () => {
    const t = tableAt("| A | B |\n| 1 | 2 |\n| ^ | 3 |".split("\n"), 0)!.block;
    expect(t.merges).toEqual([{ row: 1, col: 0, across: 1, down: 2 }]);
    expect(t.rows[2]).toEqual(["", "3"]);
    // Escaped, the same ditto stays words.
    expect(tableAt("| A | B |\n| 1 | 2 |\n| \\^ | 3 |".split("\n"), 0)!.block.rows[2]).toEqual(["^", "3"]);
  });

  it("reads marks that make no rectangle, or join the header row to the body, as empty cells", () => {
    expect(readSpans([["^", "<"], ["a", "b"]], false)).toEqual({ rows: [["", ""], ["a", "b"]], merges: [] });
    expect(readSpans([["a", "b"], ["^", "c"]], true)).toEqual({ rows: [["a", "b"], ["", "c"]], merges: [] });
    // An L shape: "a" across two columns, then down one column only.
    expect(readSpans([["a", "<"], ["^", "b"]], false).merges).toEqual([]);
  });

  it("marks a two by two merge so it reads back the same", () => {
    const merges = [{ row: 0, col: 0, across: 2, down: 2 }];
    const stored = writeSpans([["a", "", "x"], ["", "", "y"]], merges);
    expect(stored).toEqual([["a", "<", "x"], ["^", "^", "y"]]);
    expect(readSpans(stored, false).merges).toEqual(merges);
  });

  it("draws a row a merged cell reaches into with the part it continues", () => {
    const t = tableAt(TRAINING.split("\n"), 0)!.block;
    expect(rowSlots(t)[2]).toEqual([
      { kind: "below", col: 0, across: 1 },
      { kind: "cell", col: 1, text: "Compliance", across: 1, down: 1 },
      { kind: "cell", col: 2, text: "Federal collection laws", across: 1, down: 1 },
    ]);
  });

  it("reads Word's rows: a cell spanning columns and one continuing the cell above", () => {
    const run = (text: string, across = 1, joinsAbove = false) => ({ text, across, joinsAbove });
    expect(fromRuns([[run("T", 3)], [run("M", 1), run("a"), run("b")], [run("", 1, true), run("c"), run("d")]], true).merges).toEqual([
      { row: 0, col: 0, across: 3, down: 1 },
      { row: 1, col: 0, across: 1, down: 2 },
    ]);
  });

  it("keeps the merged cells of a table pasted into the editor", () => {
    const cell = (type: string, text: string, colspan = 1, rowspan = 1): PMNode => ({ type, attrs: { colspan, rowspan }, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const doc: PMNode = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "New Hire Training Modules", 3)] },
            { type: "tableRow", content: [cell("tableCell", "Collection Fundamentals", 1, 2), cell("tableCell", "Collections Overview"), cell("tableCell", "Overview of the industry")] },
            { type: "tableRow", content: [cell("tableCell", "Compliance"), cell("tableCell", "Federal collection laws")] },
          ],
        },
      ],
    };
    expect(docToMd(doc)).toBe(TRAINING);
  });
});
