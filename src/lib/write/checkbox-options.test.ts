import { describe, expect, it } from "vitest";
import { checkboxOptions, chosenIn, withChoice } from "./checkbox-options";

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
