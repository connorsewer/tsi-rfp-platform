import { describe, expect, it } from "vitest";
import { fitTable, tableToFill } from "./fill-table";

/** D-651, part 3: a draft of a table the buyer wants filled in is the buyer's table, whatever the model returns. */

const S = "3f80aaaa-1111-4222-8333-444455556666";
const KPI = "Table 2-1: KPI Comparison Template\n| KPI name | Description | Required performance | Proposer performance |\n|---|---|---|---|\n|  |  |  |  |\n|  |  |  |  |";
const LABELLED = "| Measure | Result |\n|---|---|\n| Calls answered |  |\n| Complaints |  |";
const fit = (question: string, answer: string) => fitTable(tableToFill(question)!, answer);

describe("the table a question asks TSI to fill in", () => {
  it("is found with its title, and not when the table is full or the question has none", () => {
    expect(tableToFill(KPI)).toMatchObject({ title: "Table 2-1: KPI Comparison Template", columns: ["KPI name", "Description", "Required performance", "Proposer performance"], grows: true });
    expect(tableToFill(LABELLED)).toMatchObject({ title: null, grows: false });
    expect(tableToFill("| Holiday | Date |\n|---|---|\n| New Year | January 1 |")).toBeNull();
    expect(tableToFill("Describe your staffing.")).toBeNull();
  });
});

describe("a draft of the buyer's table", () => {
  it("keeps every column in the buyer's order when the model drops, moves or adds one", () => {
    const { text, notes } = fit(KPI, `TSI meets each KPI.\n\n| KPI name | Proposer performance | Required performance | Owner |\n|---|---|---|---|\n| Abandon rate | 2% [${S}] | 6% | Lee |`);
    expect(text).toBe(`TSI meets each KPI.\n\n| KPI name | Description | Required performance | Proposer performance |\n|---|---|---|---|\n| Abandon rate |  | 6% | 2% [${S}] |`);
    expect(notes).toEqual([expect.stringContaining("Owner"), expect.stringContaining("Description (Abandon rate)")]);
  });

  it("takes as many rows as the answer needs where the buyer left blank rows", () => {
    const rows = ["A", "B", "C", "D"].map((k) => `| ${k} | d | r | p |`).join("\n");
    const { text, notes } = fit(KPI, `| KPI name | Description | Required performance | Proposer performance |\n|---|---|---|---|\n${rows}`);
    expect(text.endsWith(rows)).toBe(true);
    expect(notes).toEqual([]);
  });

  it("keeps the buyer's labelled rows, all of them, in order and in the buyer's words", () => {
    const { text, notes } = fit(LABELLED, `| Measure | Result |\n|---|---|\n| **complaints:** [${S}] | 4 |\n| Calls returned | 80% |`);
    expect(text).toBe("| Measure | Result |\n|---|---|\n| Calls answered |  |\n| Complaints | 4 |");
    expect(notes).toEqual([expect.stringContaining("Calls returned"), expect.stringContaining("Result (Calls answered)")]);
  });

  it("never moves a value to another row with the same label", () => {
    const years = "| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2024 |  |\n| Q1 | 2025 |  |";
    expect(fit(years, "| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2025 | 97% |").text).toBe("| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2024 |  |\n| Q1 | 2025 | 97% |");
  });

  it("puts a renamed column back under the buyer's name and says so", () => {
    const { text, notes } = fit(LABELLED, "| Measure | What TSI does |\n|---|---|\n| Calls answered | 97% |\n| Complaints | 4 |");
    expect(text).toBe("| Measure | Result |\n|---|---|\n| Calls answered | 97% |\n| Complaints | 4 |");
    expect(notes).toEqual([expect.stringContaining("What TSI does (Result)")]);
  });

  it("puts the buyer's blank table in an answer that left it out", () => {
    const { text, notes } = fit(KPI, "TSI tracks every KPI.");
    expect(text).toBe(`TSI tracks every KPI.\n\n${KPI.split("\n").slice(1).join("\n")}`);
    expect(notes).toEqual([expect.stringContaining("no row is filled in")]);
  });

  it("keeps the buyer's merged cells and the words after the table", () => {
    const merged = "| Measure | Results | < |\n|---|---|---|\n| Calls |  |  |\n| Complaints |  |  |";
    const { text } = fit(merged, "| Measure | Results | |\n|---|---|---|\n| Calls | 10 | 12 |\n| Complaints | 1 | 2 |\n\nTSI reports these each month.");
    expect(text).toBe("| Measure | Results | < |\n|---|---|---|\n| Calls | 10 | 12 |\n| Complaints | 1 | 2 |\n\nTSI reports these each month.");
  });

  it("never takes another table's values for the buyer's", () => {
    const other = "| Site | Seats | Hours | Lead |\n|---|---|---|---|\n| North | 40 | 24 | Lee |";
    expect(fit(KPI, other).text).toBe(`${other}\n\n${KPI.split("\n").slice(1).join("\n")}`);
  });

  it("fills labels and values that have no header", () => {
    const { text } = fit("| Company name: |  |\n| Address: |  |", "| Address | 1 Main Street |\n| Company name | TSI |");
    expect(text).toBe("| Company name: | TSI |\n| Address: | 1 Main Street |");
  });
});
