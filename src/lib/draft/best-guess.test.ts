import { describe, expect, it } from "vitest";
import { blankQuestion, blanksOf, blankText } from "./blanks";
import { gapProblem, guessWords } from "./best-guess";

const SRC = "9281c018-9216-40bc-92c6-03d41211f61d";
const OTHER = "1b2c3d4e-0000-4000-8000-000000000001";
const ctx = (over: Partial<Parameters<typeof gapProblem>[1]> = {}) => ({
  question: "Describe your call center reporting. How many calls do you answer in 24 hours?",
  sources: new Map([[SRC, "TSI answers 92% of calls within 30 seconds."]]),
  otherCompanies: ["Debt Recovery Partners"],
  ...over,
});
const gap = (text: string, blanks: Array<{ id: string; question: string }> = [], heading = "Call reporting") => ({
  part: "reporting",
  heading,
  text,
  blanks: blanks.map((b) => ({ ...b, likely: null })),
});

describe("gapProblem (D-423)", () => {
  it("keeps framing, blanks and a cited sentence whose figures the source holds", () => {
    expect(gapProblem(gap("Average wait time: [[b1]]", [{ id: "b1", question: "What is the average wait time?" }]), ctx())).toBeNull();
    expect(gapProblem(gap(`TSI answers 92% of calls within 30 seconds. [${SRC}]`), ctx())).toBeNull();
    // The question's own figures may be restated.
    expect(gapProblem(gap("Calls answered in 24 hours: [[b1]]", [{ id: "b1", question: "How many calls a day?" }]), ctx())).toBeNull();
  });

  it("drops a figure no source gives, and a cited figure the cited source does not hold", () => {
    expect(gapProblem(gap("TSI answers 95% of calls."), ctx())).toMatch(/figure no source gives: 95/);
    expect(gapProblem(gap(`TSI answers 95% of calls. [${SRC}]`), ctx())).toMatch(/figure no source gives: 95/);
  });

  it("drops a citation outside the search, and a marker without its question or a question without its marker", () => {
    expect(gapProblem(gap(`TSI answers 92% of calls. [${OTHER}]`), ctx())).toBe("cites a source outside the search");
    expect(gapProblem(gap("Wait time: [[b2]]", [{ id: "b1", question: "What is it?" }]), ctx())).toMatch(/b2 has no question/);
    expect(gapProblem(gap("Wait time: [[b1]]", [{ id: "b1", question: "A?" }, { id: "b3", question: "B?" }]), ctx())).toMatch(/b3 is not in the words/);
  });

  it("drops a certification or a standard claimed in its own words, but keeps the buyer's standard as a label", () => {
    expect(gapProblem(gap("TSI is HITRUST certified."), ctx())).toBe("states a certification");
    expect(gapProblem(gap("TSI is FedRAMP authorized."), ctx())).toBe("states a certification");
    expect(gapProblem(gap("TSI is HIPAA compliant."), ctx())).toMatch(/standard no source gives: HIPAA/);
    const asks = ctx({ question: "Are you HIPAA compliant?" });
    expect(gapProblem(gap("TSI is HIPAA compliant."), asks)).toMatch(/standard no source gives/);
    expect(gapProblem(gap("HIPAA compliance: [[b1]]", [{ id: "b1", question: "Is TSI HIPAA compliant?" }]), asks)).toBeNull();
  });

  it("drops another TSI company's name", () => {
    expect(gapProblem(gap("Debt Recovery Partners handles reporting."), ctx())).toBe("names another TSI company");
  });
});

describe("guessWords", () => {
  const gaps = [gap("Average wait time: [[b1]]", [{ id: "b1", question: "What is the average wait time?" }], "Wait time.")];

  it("writes a heading line per part where the answer takes headings (D-424), and the blanks as questions", () => {
    expect(guessWords(gaps, true)).toBe("# Wait time\n\nAverage wait time: [To confirm: What is the average wait time?]");
    expect(guessWords(gaps, false)).toBe("Average wait time: [To confirm: What is the average wait time?]");
  });
});

describe("blanks", () => {
  it("reads every blank once, and the question each asks", () => {
    const text = `A: ${blankText("How many calls?")} B: ${blankText("Is there a fee?")} C: ${blankText("How many calls?")}`;
    expect(blanksOf(text)).toEqual(["[To confirm: How many calls?]", "[To confirm: Is there a fee?]"]);
    expect(blankQuestion(blanksOf(text)[1])).toBe("Is there a fee?");
    expect(blankText("Two]\nlines")).toBe("[To confirm: Two lines]");
  });
});
