import { describe, expect, it } from "vitest";
import { asClause } from "./clause";

describe("a typed clause that ends the letter's sentence", () => {
  it("drops its own stop and lowers a capital that only starts the sentence", () => {
    expect(asClause("Keep revenue moving without avoidable delays..")).toBe("keep revenue moving without avoidable delays");
    expect(asClause("  reduce aged A/R. ")).toBe("reduce aged A/R");
  });
  it("keeps the capitals of a name or an acronym", () => {
    expect(asClause("TSI's PULSE platform")).toBe("TSI's PULSE platform");
    expect(asClause("DebtNext's dPlat")).toBe("DebtNext's dPlat");
    expect(asClause("")).toBe("");
  });
});
