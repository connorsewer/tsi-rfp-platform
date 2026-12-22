import { describe, expect, it } from "vitest";
import type { TablePlace } from "@/lib/ingest/passages/tables";
import { fillInLabels, rowWords, withoutStrayBullets } from "./row-words";
import { sameKey } from "./requirements";
import { checkboxOptions, questionWords } from "@/lib/write/checkbox-options";

const p = (text: string, shape = "paragraph", body_start = 0) => ({ text, body_start, shape, anchor: [{ page: 1, runs: [[0, 0]] as [number, number][], box: [0, 0, 1, 1] as [number, number, number, number] }] });

describe("a row's words (D-407)", () => {
  it("joins plain passages with a space, as before", () => {
    expect(rowWords([p("4.1 Describe your process.", "list_item", 4), p("Include timelines.")])).toBe("Describe your process. Include timelines.");
  });

  it("starts each passage the file numbers or bullets on its own line, number kept (D-571)", () => {
    const words = rowWords([
      p("(a) Commercial Transactions. The following provisions apply:", "list_item", 4),
      p("(i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;", "list_item", 4),
      p("(ii) FAR 52.203-17, Contractor Employee Whistleblower Rights and Requirement to Inform", "list_item", 5),
      p("Employees of Whistleblower Rights;"),
    ]);
    expect(words).toBe(
      "Commercial Transactions. The following provisions apply:\n(i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;\n(ii) FAR 52.203-17, Contractor Employee Whistleblower Rights and Requirement to Inform Employees of Whistleblower Rights;",
    );
    // A row read before this, all on one line, is the same row to Read this file again.
    expect(sameKey(words)).toBe(sameKey(words.replace(/\n/g, " ")));
  });

  it("matches a row read before the line breaks when a Word bullet sits before a numbered item", () => {
    const words = rowWords([p("The following provisions apply: o"), p("(i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;", "list_item", 4)]);
    expect(words).toBe("The following provisions apply: o\n(i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;");
    expect(sameKey(words)).toBe(sameKey("The following provisions apply: o (i) FAR 52.203-13, Contractor Code of Business Ethics and Conduct;"));
  });

  it("still makes a fill-in table of numbered labels under their question", () => {
    expect(rowWords([p("What percent will the Contractor charge?"), p("(a) New Accounts:", "list_item", 4), p("(b) Other:", "list_item", 4)])).toBe(
      "What percent will the Contractor charge?\n| (a) New Accounts: |  |\n| (b) Other: |  |",
    );
  });

  it("keeps a buyer's fill-in table, with its Word bullets dropped", () => {
    const words = rowWords([p("o What percent will the Contractor charge for the services? New Accounts: Existing Accounts (to be transferred): Garnishing: Other: o")]);
    expect(words).toBe(
      "What percent will the Contractor charge for the services?\n| New Accounts: |  |\n| Existing Accounts (to be transferred): |  |\n| Garnishing: |  |\n| Other: |  |",
    );
  });

  it("finds the fill-in labels across passages too", () => {
    expect(rowWords([p("What percent will the Contractor charge?"), p("New Accounts:"), p("Other:"), p("o")])).toBe("What percent will the Contractor charge?\n| New Accounts: |  |\n| Other: |  |");
  });

  it("keeps each cell under its own column, below a merged cell and after a blank one (D-651)", () => {
    const row = (text: string, table: TablePlace) => ({ ...p(text, "table_row"), style: { table } });
    expect(
      rowWords([
        row("Service\tItem\tCount", { n: 1, row: 1, size: { rows: 4, columns: 3 } }),
        row("Billing\tLetters\ttwo", { n: 1, row: 2, merged: [{ col: 1, across: 1, down: 2 }] }),
        row("Calls\tfive", { n: 1, row: 3, at: [2, 3] }),
      ]),
    ).toBe("| Service | Item | Count |\n| Billing | Letters | two |\n| ^ | Calls | five |");
  });

  it("keeps two or more table rows as a table under their lead-in", () => {
    const words = rowWords([p("City's # of accounts as of mid-June 2026:"), p("Total Dollar amount\t$11,262,007", "table_row"), p("Average account size\t$351.47", "table_row")]);
    expect(words).toBe("City's # of accounts as of mid-June 2026:\n| Total Dollar amount | $11,262,007 |\n| Average account size | $351.47 |");
  });

  it("leaves a single table row and a workbook's rows as words", () => {
    expect(rowWords([p("Q1\tDescribe your process\t", "table_row")])).toBe("Q1\tDescribe your process");
    const sheet = (text: string) => ({ text, body_start: 0, shape: "table_row", anchor: [{ sheet: "Q", row: 1, cols: [1, 2] }] });
    expect(rowWords([sheet("Rate\t10"), sheet("Fee\t5")])).toBe("Rate\t10 Fee\t5");
  });

  it("reads no table into ordinary words that use colons", () => {
    expect(fillInLabels("Note: the City may extend the term.")).toBeNull();
    expect(fillInLabels("Describe your process. Timeline: within 30 days.")).toBeNull();
    expect(fillInLabels("Provide the following. Name:")).toBeNull();
    expect(fillInLabels("Proposers shall address the following. Technical Approach: Management Plan: Staffing:")).toBeNull();
    expect(fillInLabels("Questions must be submitted to the contact below. Contact: Email:")).toBeNull();
    expect(fillInLabels("What will the monthly reports show? Reports include: Collections: Adjustments:")).toBeNull();
    expect(fillInLabels("Who is your contact? Name: Email:")).toEqual({ lead: "Who is your contact?", labels: ["Name:", "Email:"] });
  });

  it("drops a lone o bullet only at either end", () => {
    expect(withoutStrayBullets("o Describe the plan. o")).toBe("Describe the plan.");
    expect(withoutStrayBullets("as set forth in Exhibit o")).toBe("as set forth in Exhibit o");
    expect(withoutStrayBullets("Say yes or no")).toBe("Say yes or no");
    expect(withoutStrayBullets("o the rest")).toBe("o the rest");
  });

  it("matches a row read with its bullets and flat to the same row read as a table", () => {
    const before = "o What percent will the Contractor charge for the services? New Accounts: Other: o";
    expect(sameKey(rowWords([p(before)]))).toBe(sameKey(before));
  });

  it("reads a box in a table cell as a Checkbox option", () => {
    const text = rowWords([p("Check the fee structure you propose."), p("Contingency fee\t☐", "table_row"), p("Flat fee per account\t☐", "table_row")]);
    expect(checkboxOptions(text)).toEqual(["Contingency fee", "Flat fee per account"]);
    expect(questionWords({ requirement_text: text, response_type: "checkbox", options_chosen: ["Flat fee per account"] })).toContain("Flat fee per account ☒");
  });
});
