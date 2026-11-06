import { describe, expect, it } from "vitest";
import { fillInLabels, rowWords, withoutStrayBullets } from "./row-words";

const p = (text: string, shape = "paragraph", body_start = 0) => ({ text, body_start, shape, anchor: [{ page: 1, runs: [[0, 0]] as [number, number][], box: [0, 0, 1, 1] as [number, number, number, number] }] });

describe("a row's words (D-407)", () => {
  it("joins plain passages with a space, as before", () => {
    expect(rowWords([p("4.1 Describe your process.", "list_item", 4), p("Include timelines.")])).toBe("Describe your process. Include timelines.");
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
    expect(fillInLabels("Complete the form. Company name: Address: Phone:")).toEqual({ lead: "Complete the form.", labels: ["Company name:", "Address:", "Phone:"] });
  });

  it("drops a lone o bullet only at either end", () => {
    expect(withoutStrayBullets("o Describe the plan o")).toBe("Describe the plan");
    expect(withoutStrayBullets("Say yes or no")).toBe("Say yes or no");
    expect(withoutStrayBullets("o the rest")).toBe("o the rest");
  });
});
