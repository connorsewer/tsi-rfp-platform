import { describe, expect, it } from "vitest";
import { QUESTION_PAIRS } from "./question-match.cases";
import { QUESTION_MATCH, questionShare, sameQuestion, sameWord } from "./shipped";

describe("the question test on live pairs (D-597)", () => {
  const kept = (same: boolean) => QUESTION_PAIRS.filter((p) => p.same === same && sameQuestion(p.title, p.q)).length;
  const total = (same: boolean) => QUESTION_PAIRS.filter((p) => p.same === same).length;

  it("keeps nearly every pair that asks the same thing in other words", () => {
    expect(kept(true) / total(true)).toBeGreaterThanOrEqual(0.9);
  });

  it("drops most pairs that only share some of the entry's words", () => {
    expect(kept(false) / total(false)).toBeLessThanOrEqual(0.2);
  });

  it("meets a word in its other forms, and not short words that only start alike", () => {
    for (const [a, b] of [["operating", "operation"], ["licensed", "licences"], ["contractor", "subcontractor"], ["train", "training"], ["report", "reporting"]]) expect(sameWord(a, b)).toBe(true);
    for (const [a, b] of [["support", "supplier"], ["plan", "plant"], ["account", "accuracy"], ["compliance", "complaint"], ["collection", "college"], ["procedure", "process"]]) expect(sameWord(a, b)).toBe(false);
    expect(questionShare("What are your standard hours of operation?", "What are your normal operating days and hours?")).toBeGreaterThanOrEqual(QUESTION_MATCH);
  });

  it("does not count the words every RFP uses for the parties", () => {
    expect(questionShare("What is the Bidder's company profile?", "Does the Bidder's company accept checks?")).toBe(0);
  });
});
