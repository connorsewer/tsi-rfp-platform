import { describe, expect, it } from "vitest";
import { rareTerms } from "./rare";

describe("rareTerms (D-153)", () => {
  it("keeps the names the word search splits or drops", () => {
    const terms = rareTerms("Do you hold a SOC 2 Type II report and comply with PCI DSS and Reg F?");
    expect(terms).toEqual(expect.arrayContaining(["SOC 2", "Type II", "PCI", "DSS", "Reg F"]));
  });

  it("keeps codes, joined tokens and capitalised names, and skips question words", () => {
    const terms = rareTerms('Describe your integration with Epic Resolute under RFP 25-00116 and "toll-by-plate" accounts.');
    expect(terms).toEqual(expect.arrayContaining(["Epic Resolute", "25-00116", "toll-by-plate"]));
    expect(terms).not.toContain("Describe");
  });

  it("finds nothing in a plain question", () => {
    expect(rareTerms("how do you train your staff on new procedures?")).toEqual([]);
  });
});
