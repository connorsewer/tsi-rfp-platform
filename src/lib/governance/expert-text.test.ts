import { describe, expect, it } from "vitest";
import { expertDetail, expertQuestionText, plainQuestionProblems } from "./expert-text";

describe("expertDetail", () => {
  it("drops overlay codes and the superseded row", () => {
    expect(expertDetail('"4,900" is not what the registry says for Employees: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.')).toBe(
      '"4,900" is not what TSI\'s records say for Employees: TSI\'s records say 10,000+.',
    );
  });

  it("drops the approver code on a certification flag and keeps the rule", () => {
    expect(expertDetail('"HITRUST certified" may not be asserted (D3, Budish (Compliance)). TSI doesn\'t hold HITRUST. Leave it out.')).toBe(
      '"HITRUST certified" cannot go in an answer. TSI doesn\'t hold HITRUST. Leave it out.',
    );
  });

  it("says a source's trust status in words", () => {
    expect(expertDetail("stale: MFA policy is not usable as a source until someone re-approves it.")).toBe("Stale: MFA policy is not usable as a source until someone re-approves it.");
  });

  it("leaves plain details alone", () => {
    expect(expertDetail("No source was frozen for this draft, so nothing supports this commitment.")).toBe("No source was frozen for this draft, so nothing supports this commitment.");
  });
});

describe("expertQuestionText", () => {
  const id = "3f2b8c1e-4d5a-4e6f-8a7b-9c0d1e2f3a4b";

  it("takes out evidence ids in brackets and keeps the paragraphs", () => {
    expect(expertQuestionText(`Does MFA cover service accounts? [${id}]\n\nOur draft says yes [${id}; ${id}] and cites S1 [S1].`)).toBe("Does MFA cover service accounts?\n\nOur draft says yes and cites S1.");
  });

  it("leaves other brackets alone", () => {
    expect(expertQuestionText("Confirm the [Insured] limit is $5,000,000.")).toBe("Confirm the [Insured] limit is $5,000,000.");
  });
});

describe("plainQuestionProblems", () => {
  it("passes a short plain question", () => {
    expect(plainQuestionProblems("Call recording retention", "Do we keep call recordings for at least 36 months for Affirm accounts? If not, how long do we keep them? If a document answers this, send it and say which section.")).toEqual([]);
  });

  it("lets the buyer's own word through: a buyer asks for evidence of insurance too", () => {
    expect(plainQuestionProblems("Certificate of insurance", "Can you send evidence of insurance for general liability? The buyer asks for it with the bid.")).toEqual([]);
  });

  it("names a long question, a long subject, an id and the team's own words", () => {
    const long = Array.from({ length: 90 }, () => "word").join(" ");
    expect(plainQuestionProblems("SME clarification needed on the core policy and billing system integration", `${long} Please provide current governed evidence [3f2b8c1e-4d5a-4e6f-8a7b-9c0d1e2f3a4b].`)).toEqual([
      "the question is 96 words, over 80",
      "the subject is 11 words, over 10",
      "it quotes a record id",
      'it says "sme", "governed"',
    ]);
  });
});
