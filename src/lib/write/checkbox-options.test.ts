import { describe, expect, it } from "vitest";
import { checkboxOptions, chosenIn, questionAbove, questionWords, withChoice } from "./checkbox-options";

const OREGON = "Are the percentages noted above less than those listed in the State of Oregon MSA? All ☐ None ☐ Some ☐";

describe("checkboxOptions", () => {
  it("reads the word before each box", () => {
    expect(checkboxOptions(OREGON)).toEqual(["All", "None", "Some"]);
  });
  it("reads the word after each box when a box comes first", () => {
    expect(checkboxOptions("Is the firm certified? ☐ Yes ☐ No")).toEqual(["Yes", "No"]);
    expect(checkboxOptions("Check one:\n[ ] Small business [ ] Large business.")).toEqual(["Small business", "Large business"]);
  });
  it("reads an option as long as a sentence", () => {
    expect(checkboxOptions("Which describes your firm? [ ] We hold a collection agency licence in every state we serve [ ] We do not hold licences")).toEqual(["We hold a collection agency licence in every state we serve", "We do not hold licences"]);
  });
  it("reads a Wingdings box a PDF gave in the private-use range", () => {
    expect(checkboxOptions("Bonded? Yes  No ")).toEqual(["Yes", "No"]);
  });
  it("keeps only the option, not a run-in sentence, before the first box", () => {
    expect(checkboxOptions("Do you comply with section four Yes ☐ No ☐")).toEqual(["Yes", "No"]);
  });
  it("reads boxes-first wording with no clause end before the first box", () => {
    expect(checkboxOptions("Do you agree to all terms and conditions in Attachment B \u2610 Yes \u2610 No")).toEqual(["Yes", "No"]);
    expect(withChoice("Do you agree to all terms and conditions in Attachment B \u2610 Yes \u2610 No", ["Yes"])).toBe("Do you agree to all terms and conditions in Attachment B \u2612 Yes \u2610 No");
    // Words after the last box that are longer than the options are the next sentence, not an option.
    expect(checkboxOptions("All \u2610 None \u2610 Some \u2610 If none, explain below.")).toEqual(["All", "None", "Some"]);
  });
  it("keeps only the option, not the sentence after it, at the last box", () => {
    expect(checkboxOptions("Bonded? \u2610 Yes \u2610 No If no, please explain below")).toEqual(["Yes", "No"]);
  });
  it("finds none when the words hold no boxes or a box has no word", () => {
    expect(checkboxOptions("Describe your process.")).toEqual([]);
    expect(checkboxOptions("Yes ☐ ☐")).toEqual([]);
    expect(checkboxOptions("Yes ☐ yes ☐")).toEqual([]);
  });
});

describe("withChoice", () => {
  it("marks the chosen box and opens the rest", () => {
    expect(withChoice(OREGON, ["None"])).toBe("Are the percentages noted above less than those listed in the State of Oregon MSA? All ☐ None ☒ Some ☐");
    expect(withChoice("Is the firm certified? [x] Yes [ ] No", ["no"])).toBe("Is the firm certified? [ ] Yes [X] No");
    expect(withChoice("Size? Small \u25a1 Large \u25a1", ["Small"])).toBe("Size? Small \u25a0 Large \u25a1");
  });
  it("prints the words as given when nothing is chosen", () => {
    expect(withChoice(OREGON, null)).toBe(OREGON);
    expect(withChoice(OREGON, [])).toBe(OREGON);
  });
  it("ignores a choice no longer in the words", () => {
    expect(withChoice(OREGON, ["Most"])).toBe(OREGON);
    expect(chosenIn(OREGON, ["Most", "some"])).toEqual(["Some"]);
  });
});

describe("questionAbove (D-651)", () => {
  const q = (requirement_text: string) => ({ requirement_text, response_type: "narrative" as const, options_chosen: null });
  const HEAD = "| KPI name | Required Performance | Proposer's Result |\n|---|---|---|";
  const kpi = q(`Table 1-5: KPI Comparison\n${HEAD}\n|  |  |  |\n|  |  |  |`);
  const staff = q("Table 2: Staffing\n| Role | Count | Rate |\n|---|---|---|\n| Manager |  | per month |\n| Agent |  | per hour |\n| Auditor |  | per hour |");

  it("prints only the title when the answer's table shows every column and row of the buyer's", () => {
    expect(questionAbove(kpi, `TSI meets each KPI.\n\n${HEAD}\n| Calls answered | 90% | 97% |`)).toBe("Table 1-5: KPI Comparison");
    // A person moved a column, made a label bold, and added a row and a column.
    expect(questionAbove(staff, "| Role | Rate | Count | Site |\n|---|---|---|---|\n| Trainer | per hour | 1 | East |\n| Agent | per hour | 40 | East |\n| **Manager** [a1] | per month | 2 | East |\n| Auditor | per hour | 3 | West |")).toBe("Table 2: Staffing");
  });

  it.each([
    ["a column is gone", kpi, "| KPI name | Required Performance |\n|---|---|\n| Calls answered | 90% |"],
    ["a column has another name", kpi, "| KPI name | Required Performance | Notes |\n|---|---|---|\n| Calls answered | 90% | None |"],
    ["another table shares one column name", kpi, "| KPI name | Owner |\n|---|---|\n| Calls answered | Operations |"],
    ["another table of the same width has no header", kpi, "| Dallas | Texas | 40 |\n| Tampa | Florida | 12 |"],
    ["rows are gone", staff, "| Role | Count | Rate |\n|---|---|---|\n| Manager | 2 | per month |"],
    ["the buyer's words in a row are gone", staff, "| Role | Count | Rate |\n|---|---|---|\n| Manager | 2 |  |\n| Agent | 40 | per hour |\n| Auditor | 3 | per hour |"],
    ["there is no table", kpi, "TSI meets each KPI."],
  ])("keeps every word of the buyer when %s", (_, question, answer) => {
    expect(questionAbove(question, answer)).toBe(questionWords(question));
  });

  it("keeps every word when a row the buyer has twice is there once", () => {
    const twice = q("Table 3: Hours\n| Day | Hours |\n|---|---|\n| Weekday |  |\n| Holiday |  |\n| Holiday |  |");
    expect(questionAbove(twice, "| Day | Hours |\n|---|---|\n| Weekday | 8 |\n| Holiday | 4 |")).toBe(questionWords(twice));
  });

  it("keeps the words of a second table the answer is not asked to fill", () => {
    const two = q(`Use these targets.\n| Target | Level |\n|---|---|\n| Calls | 90% |\n\nTable 1-5: KPI Comparison\n${HEAD}\n|  |  |  |`);
    expect(questionAbove(two, `${HEAD}\n| Calls answered | 90% | 97% |`)).toContain("Calls 90%");
  });
});
