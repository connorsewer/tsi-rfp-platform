import { describe, expect, it } from "vitest";
import { blankQuestion, blanksOf, blankText } from "./blanks";
import { gapProblem, guessBlanks, guessRefused, guessWords, strictGuess } from "./best-guess";
import { DEFAULT_CERTIFICATIONS } from "@/lib/governance/certifications";

/** The shipped Facts set: HITRUST not held, ISO 27001 aligned. */
const D = DEFAULT_CERTIFICATIONS;

const SRC = "9281c018-9216-40bc-92c6-03d41211f61d";
const OTHER = "1b2c3d4e-0000-4000-8000-000000000001";
const ctx = (over: Partial<Parameters<typeof gapProblem>[1]> = {}) => ({
  question: "Describe your call center reporting. How many calls do you answer in 24 hours?",
  sources: new Map([[SRC, "TSI answers 92% of calls within 30 seconds."]]),
  otherCompanies: ["Debt Recovery Partners"],
  certifications: D,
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

describe("a strict guess (D-525, Signet Lite A6)", () => {
  const PRICE = "Provide your pricing per account placed, and any fees for monthly reporting.";
  const price = ctx({ question: PRICE, sources: new Map([[SRC, "TSI charged $4.25 per account placed in 2023."]]), strict: true });

  it("is strict for a price, legal, contract or certification question, and for a question whose words hold money or a standard", () => {
    expect(strictGuess({ category: "pricing", requirement_text: "Describe it." })).toBe(true);
    expect(strictGuess({ category: "certification", requirement_text: "Describe it." })).toBe(true);
    expect(strictGuess({ category: "general", requirement_text: PRICE })).toBe(true);
    expect(strictGuess({ category: "general", requirement_text: "Are you HITRUST certified?" })).toBe(true);
    expect(strictGuess({ category: "general", requirement_text: "Describe your call center reporting." })).toBe(false);
  });

  it("keeps labels in the buyer's words and blanks that ask the yes or no first", () => {
    const g = gap("Price per account placed: [[b1]]\nMonthly reporting fee: [[b2]]", [{ id: "b1", question: "What is the price per account placed?" }, { id: "b2", question: "Is there a fee for monthly reporting?" }], "Pricing");
    expect(gapProblem(g, price)).toBeNull();
    expect(gapProblem(gap("Exceptions to the terms: [[b1]]", [{ id: "b1", question: "Does TSI accept the terms as written?" }], "Contract terms"), ctx({ question: "List any exceptions to the terms in section 8.2.", strict: true }))).toBeNull();
  });

  it("drops an old price even when a cited source holds it, and any sentence that is not a label", () => {
    expect(gapProblem(gap(`TSI charges $4.25 per account placed. [${SRC}]`, [], "Pricing"), price)).toBe("cites a source in a strict guess");
    expect(gapProblem(gap("Price per account placed: $4.25 [[b1]]", [{ id: "b1", question: "Is this still right?" }], "Pricing"), price)).toMatch(/more than a label in a strict guess: \$4\.25/);
    expect(gapProblem(gap("TSI offers competitive pricing. [[b1]]", [{ id: "b1", question: "What is the price?" }], "Pricing"), price)).toMatch(/more than a label/);
  });

  it("checks each blank's question too: no figure the question does not give, and no certification", () => {
    expect(gapProblem(gap("Price per account placed: [[b1]]", [{ id: "b1", question: "Is the price still $4.25?" }], "Pricing"), price)).toMatch(/b1 states a figure/);
    const hitrust = ctx({ question: "Describe your security program.", strict: true });
    expect(gapProblem(gap("Security certification: [[b1]]", [{ id: "b1", question: "Confirm TSI is HITRUST certified." }], "Security"), hitrust)).toMatch(/b1 names a standard|b1 states a certification/);
    const asks = ctx({ question: "Are you HITRUST certified?", strict: true });
    expect(gapProblem(gap("Certification asked about: [[b1]]", [{ id: "b1", question: "Does TSI hold the certification asked about?" }], "Certification"), asks)).toBeNull();
    // A label that names HITRUST still meets the certification check, the second layer: the answer would carry it.
    expect(gapProblem(gap("HITRUST certification: [[b1]]", [{ id: "b1", question: "Does TSI hold the certification asked about?" }], "Certification"), asks)).toBe("states a certification");
    expect(gapProblem(gap("Certification: [[b1]]", [{ id: "b1", question: "Confirm TSI is HITRUST certified." }], "Certification"), asks)).toBe("blank b1 states a certification");
  });

  it("has no likely values, so no Use press can put an old price in", () => {
    const output = { result: { result: { uncovered_parts: [], skipped: null, gaps: [{ part: "p", heading: "Pricing", text: "Price: [[b1]]", blanks: [{ id: "b1", question: "What is the price?", likely: { value: "$4.25 per account", source_id: SRC } }] }] } } };
    expect(guessBlanks(output, true)).toEqual([{ question: "What is the price?", likely: null }]);
    expect(guessBlanks(output, false)[0].likely?.value).toBe("$4.25 per account");
  });

  it("is never refused at the switch's default, and refused with it on", () => {
    expect(guessRefused("pricing")).toBeNull();
    expect(guessRefused("general")).toBeNull();
    expect(guessRefused("pricing", true)).toMatch(/does not guess at prices/);
    expect(guessRefused("general", true)).toBeNull();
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
