import { describe, expect, it } from "vitest";
import { expertDetail, expertQuestionText } from "./expert-text";

describe("expertDetail", () => {
  it("drops overlay codes and the superseded row", () => {
    expect(expertDetail('"4,900" is not what the registry says for Employees: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.')).toBe(
      '"4,900" is not what TSI\'s records say for Employees: TSI\'s records say 10,000+.',
    );
  });

  it("drops the approver code on a certification flag and keeps the rule", () => {
    expect(expertDetail('"HITRUST certified" may not be asserted (D3, Budish (Compliance)). TSI doesn\'t hold HITRUST. Leave it out.')).toBe(
      '"HITRUST certified" can\u2019t go in an answer. TSI doesn\'t hold HITRUST. Leave it out.',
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
