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

describe("a value whose place is not certain", () => {
  /** The buyer's table, the draft's, the table that is stored, and what the reviewer reads. */
  it.each([
    ["repeated rows, one dropped", "| Name |  |\n| Phone |  |\n| Name |  |\n| Phone |  |", "| Name | Alpha |\n| Name | Beta |\n| Phone | 555-0102 |", "| Name | Alpha |\n| Phone |  |\n| Name |  |\n| Phone |  |", "Name: Beta; Phone: 555-0102"],
    [
      "a row under a merged label, dropped",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 |  |\n| ^ | Q2 |  |\n| South | Q1 |  |\n| ^ | Q2 |  |",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 | 1 |\n| South | Q1 | 3 |\n| ^ | Q2 | 4 |",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 | 1 |\n| ^ | Q2 |  |\n| South | Q1 | 3 |\n| ^ | Q2 | 4 |",
      "Result (North, Q2)",
    ],
    [
      "a merged label the draft left blank",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 |  |\n| ^ | Q2 |  |\n| South | Q1 |  |\n| ^ | Q2 |  |",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 | 1 |\n| South | Q1 | 3 |\n|  | Q2 | 4 |",
      "| Site | Quarter | Result |\n|---|---|---|\n| North | Q1 | 1 |\n| ^ | Q2 |  |\n| South | Q1 | 3 |\n| ^ | Q2 | 4 |",
      "Result (North, Q2)",
    ],
    [
      "no header and one column fewer",
      "| KPI | Description | Required | Result |\n|---|---|---|---|\n| Calls answered |  |  |  |\n| Complaints |  |  |  |",
      "| Calls answered | 80% in 30 s | 92% |\n| Complaints | 5 | 4 |",
      "| KPI | Description | Required | Result |\n|---|---|---|---|\n| Calls answered |  |  |  |\n| Complaints |  |  |  |",
      "Calls answered: 80% in 30 s, 92%",
    ],
    [
      "repeated column names, one dropped",
      "| Site | Count | Site | Count |\n|---|---|---|---|\n|  |  |  |  |",
      "| Site | Site | Count |\n|---|---|---|\n| North | South | 12 |",
      "| Site | Count | Site | Count |\n|---|---|---|---|\n| North |  | South |  |",
      "Count: 12",
    ],
    [
      "a row of one section, given under another",
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls |  |\n| Complaints |  |\n| Year 2 | < |\n| Calls |  |\n| Complaints |  |",
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls | 100 |\n| Year 2 | < |\n| Calls | 200 |\n| Complaints | 1 |\n| Complaints | 2 |",
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls | 100 |\n| Complaints |  |\n| Year 2 | < |\n| Calls | 200 |\n| Complaints |  |",
      "Complaints: 1; Complaints: 2",
    ],
    [
      "rows under a section name the draft left out",
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls |  |\n| Year 2 | < |\n| Calls |  |",
      "| Measure | Result |\n|---|---|\n| Calls | 200 |\n| Calls | 100 |",
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls |  |\n| Year 2 | < |\n| Calls |  |",
      "Calls: 200; Calls: 100",
    ],
    ["a labelled row whose other words changed", "| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2024 |  |\n| Q2 | 2024 |  |", "| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2025 | 97% |\n| Q2 | 2024 | 98% |", "| Quarter | Year | Result |\n|---|---|---|\n| Q1 | 2024 |  |\n| Q2 | 2024 | 98% |", "Q1: 2025, 97%"],
  ])("is left empty and named: %s", (_case, buyer, draft, stored, named) => {
    const { text, notes } = fit(buyer, draft);
    expect(text).toBe(stored);
    expect(notes.join("\n")).toContain(named);
  });

  it("follows its section when the draft gives the sections in another order", () => {
    const { text, notes } = fit(
      "| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls |  |\n| Complaints |  |\n| Year 2 | < |\n| Calls |  |\n| Complaints |  |",
      "| Measure | Result |\n|---|---|\n| Year 2 |  |\n| Calls | 200 |\n| Complaints | 2 |\n| Year 1 |  |\n| Calls | 100 |\n| Complaints | 1 |",
    );
    expect(text).toBe("| Measure | Result |\n|---|---|\n| Year 1 | < |\n| Calls | 100 |\n| Complaints | 1 |\n| Year 2 | < |\n| Calls | 200 |\n| Complaints | 2 |");
    expect(notes).toEqual([]);
  });

  it("keeps the first row of labels and values when the draft marks it as a header", () => {
    expect(fit("| Company name |  |\n| Address |  |", "| Company name | TSI |\n|---|---|\n| Address | 1 Main Street |").text).toBe("| Company name | TSI |\n| Address | 1 Main Street |");
  });

  describe("under a section, whatever the draft does with the sections", () => {
    type Section = [head: string, rows: Section[] | string[]];
    const isSections = (rows: Section[] | string[]): rows is Section[] => Array.isArray(rows[0]);
    const years: Section[] = [["Year 1", ["Calls", "Complaints"]], ["Year 2", ["Calls", "Complaints"]]];
    /** Each value says which section and row it belongs to. */
    const rowsOf = (sections: Section[], answered: boolean, path = ""): string[][] =>
      sections.flatMap(([head, rows]) => [[head, "<"], ...(isSections(rows) ? rowsOf(rows, answered, `${path}${head} `) : rows.map((row) => [row, answered ? `${path}${head} ${row}` : ""]))]);
    const orders = <T,>(all: T[]): T[][] => (all.length < 2 ? [all] : all.flatMap((x, k) => orders(all.filter((_, i) => i !== k)).map((rest) => [x, ...rest])));
    /** The sections in every order, each one left out, and each one given twice. */
    const changed = (all: Section[]): Section[][] => [...orders(all), ...all.map((_, k) => all.filter((_, i) => i !== k)), ...all.flatMap((x) => [[...all, x], [x, ...all]])].filter((x) => x.length > 0);
    const within = (all: Section[]) => all.flatMap(([head, rows], k) => (isSections(rows) ? changed(rows).map((sub): Section[] => all.map((x, i) => (i === k ? [head, sub] : x))) : []));
    const table = (rows: string[][]) => ["| Measure | Result |", "|---|---|", ...rows.map((x) => `| ${x.join(" | ")} |`)].join("\n");

    it.each<[string, Section[]]>([
      ["one level", [...years, ["Year 3", ["Calls", "Complaints"]]]],
      ["two levels", [["North", years], ["South", years]]],
    ])("never stores a value under the wrong section, and names each value it leaves out: %s", (_levels, sections) => {
      const wanted = rowsOf(sections, true);
      const whole = [...changed(sections), ...within(sections)].map((x) => rowsOf(x, true));
      const drafts = whole.flatMap((rows) => [rows, ...rows.map((_, k) => rows.filter((_, i) => i !== k))]);
      let stored = 0;
      for (const draft of drafts) {
        const { text, notes } = fit(table(rowsOf(sections, false)), table(draft));
        const got = text.split("\n").slice(2).map((line) => line.split("|")[2].trim());
        got.forEach((value, k) => expect(["", wanted[k][1]], table(draft)).toContain(value));
        stored += got.filter((v) => v && v !== "<").length;
        const out = draft.filter(([, v]) => v !== "<" && !got.includes(v));
        if (out.length) expect(notes.join(), table(draft)).toContain("were left out");
      }
      expect(stored).toBeGreaterThan(drafts.length);
    });
  });
});
