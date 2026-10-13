import { describe, expect, it } from "vitest";
import { bareMarker, leadingLabel } from "./labels";

const label = (text: string) => leadingLabel(text)?.label ?? null;

describe("leadingLabel: the buyer's number at the start of a passage", () => {
  it.each([
    ["1. EXECUTION OF PROPOSAL: All responses", "1"],
    ["10. DISPUTES: Any person", "10"],
    ["1.1 ITN Conditions", "1.1"],
    ["1.1.1 Vendor Acknowledges ITN Conditions", "1.1.1"],
    ["4.3.2. The Contractor shall", "4.3.2"],
    ["2) Describe your approach", "2"],
    ["a. Data migration approach", "a"],
    ["B) Pricing", "B"],
    ["(b) the vendor shall", "b"],
    ["(iv) reporting", "iv"],
    ["iv. Reporting", "iv"],
    ["Q12 Describe your SLA", "Q12"],
    ["M-3. Mandatory insurance", "M-3"],
    ["REQ-4.1: Encryption at rest", "REQ-4.1"],
    ["Section 7.1 Scope of Work", "Section 7.1"],
    ["ARTICLE IV. TERM", "ARTICLE IV"],
  ])("%s → %s", (text, expected) => {
    expect(label(text)).toBe(expected);
  });

  it.each([
    ["1.5 million claims were processed last year"],
    ["12 months of statements"],
    ["2027-ITN-0008-AK"],
    ["Section 119.07, F.S. This includes material"],
    ["Section 7.1 of the contract applies"],
    ["U.S. law governs"],
    ["e.g. the vendor"],
    ["W-9 forms are required"],
    ["COVID-19 protocols"],
    ["A bid may not be altered"],
    ["FY2026 budget"],
  ])("no label in %s", (text) => {
    expect(leadingLabel(text)).toBeNull();
  });

  it("knows a bullet, which starts an item but carries no number", () => {
    expect(leadingLabel("• Review submitted charges")).toEqual({ label: null, bullet: true, end: 2 });
    // Symbol and Wingdings bullets with no Unicode land in the private-use range.
    expect(leadingLabel(" Zero-tolerance policy")?.bullet).toBe(true);
  });

  it("says where the words after the marker start", () => {
    const text = "1.   EXECUTION OF PROPOSAL";
    expect(text.slice(leadingLabel(text)!.end)).toBe("EXECUTION OF PROPOSAL");
  });
});

describe("bareMarker: a list number drawn as its own object", () => {
  it.each(["1.", "16.", "A.", "C.", "•", "1.1", "(b)", "iv."])("%s is a marker", (t) => {
    expect(bareMarker(t)).not.toBeNull();
  });
  it.each(["4", "12", "EXECUTION", "1. EXECUTION", "Page 3", ""])("%s is not", (t) => {
    expect(bareMarker(t)).toBeNull();
  });
});
