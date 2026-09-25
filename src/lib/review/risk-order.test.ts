import { describe, expect, it } from "vitest";
import { byRisk, riskReason, type RiskInput } from "./risk-order";

const flag = (kind: string, verdict: string, detail = "d") => ({ kind, verdict, claim_text: "TSI answers every call within 30 seconds.", detail });
const newText = flag("citation_check", "amber", "New text: found in no cited source.");

describe("the review queue by risk (AI plan 3.6)", () => {
  const rows: Array<{ id: string } & RiskInput> = [
    { id: "clean", flags: [], binding: false, risk_score: 1, checked: true },
    { id: "unchecked", flags: [], binding: false, risk_score: null, checked: false },
    { id: "amber number", flags: [flag("number_check", "amber")], binding: false, risk_score: 1.5, checked: true },
    { id: "new text", flags: [newText], binding: false, risk_score: 1.5, checked: true },
    { id: "commits", flags: [], binding: true, risk_score: 1, checked: true },
    { id: "contradicted", flags: [flag("number_check", "red")], binding: true, risk_score: 3, checked: true },
    { id: "blocked", flags: [flag("d3_certification", "blocked")], binding: false, risk_score: 4, checked: true },
  ];

  it("puts blocked and contradicted claims first, then answers that commit TSI, then new text, then by score", () => {
    expect(byRisk(rows, (r) => r).map((r) => r.id)).toEqual(["blocked", "contradicted", "commits", "new text", "amber number", "unchecked", "clean"]);
  });

  it("names why an answer sits where it does", () => {
    expect(rows.map((r) => riskReason(r))).toEqual([null, null, null, "new_text", "commits", "contradicted", "blocked"]);
  });

  it("doesn't count a citation read that failed or a changed source as new text", () => {
    expect(riskReason({ flags: [flag("citation_check", "amber", "Not checked: the judge was unavailable.")], binding: false, risk_score: null })).toBeNull();
    expect(riskReason({ flags: [flag("citation_check", "amber", "The source changed or was removed.")], binding: false, risk_score: null })).toBeNull();
  });

  it("keeps the caller's order between equals", () => {
    const same = ["b", "a", "c"].map((id) => ({ id, flags: [], binding: true, risk_score: 1 }));
    expect(byRisk(same, (r) => r, (a, b) => a.id.localeCompare(b.id)).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});
