import { describe, expect, it } from "vitest";
import { asClause } from "./clause";

describe("a typed clause that ends the letter's sentence", () => {
  it("drops its own stop and lowers the capital of an opening verb", () => {
    expect(asClause("Keep revenue moving without avoidable delays..")).toBe("keep revenue moving without avoidable delays");
    expect(asClause("  reduce aged A/R. ")).toBe("reduce aged A/R");
  });
  it("keeps the capitals of a name or an acronym", () => {
    expect(asClause("TSI's PULSE platform")).toBe("TSI's PULSE platform");
    expect(asClause("DebtNext's dPlat")).toBe("DebtNext's dPlat");
    expect(asClause("Medicaid members reach care without billing delays.")).toBe("Medicaid members reach care without billing delays");
    expect(asClause("")).toBe("");
  });
});
