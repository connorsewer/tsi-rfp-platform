import { describe, expect, it } from "vitest";
import { CONDITIONAL_PURSUE_MIN, ELIGIBILITY_FLOOR, PURSUE_MIN, weightedRecommendation } from "./rank";

const EQUAL = { eligibility: 1, attractiveness: 1, delivery_feasibility: 1 };

describe("weightedRecommendation", () => {
  it("re-ranks the same scores differently under two weight sets, with no model call", () => {
    // Strong eligibility, weak feasibility: which one leadership cares about decides it.
    const scores = { eligibility: 5, attractiveness: 5, delivery_feasibility: 1 };

    const equal = weightedRecommendation(scores, EQUAL);
    expect(equal.weighted_score).toBeCloseTo(11 / 3, 5);
    expect(equal.recommendation).toBe("conditional_pursue");

    const feasibilityLed = weightedRecommendation(scores, { eligibility: 1, attractiveness: 1, delivery_feasibility: 3 });
    expect(feasibilityLed.weighted_score).toBeCloseTo(13 / 5, 5);
    expect(feasibilityLed.recommendation).toBe("needs_diligence");

    const valueLed = weightedRecommendation(scores, { eligibility: 3, attractiveness: 3, delivery_feasibility: 1 });
    expect(valueLed.weighted_score).toBeCloseTo(31 / 7, 5);
    expect(valueLed.recommendation).toBe("pursue");
  });

  it("stays on the 1-5 scale whatever the weights sum to, and reports each contribution", () => {
    const result = weightedRecommendation({ eligibility: 4, attractiveness: 4, delivery_feasibility: 4 }, { eligibility: 9, attractiveness: 9, delivery_feasibility: 9 });
    expect(result.weighted_score).toBeCloseTo(4, 5);
    expect(result.recommendation).toBe("pursue");
    expect(result.contributions).toHaveLength(3);
    expect(result.contributions.reduce((sum, c) => sum + c.share, 0)).toBeCloseTo(1, 5);
  });

  it("caps at needs diligence when eligibility is at the floor, and never turns a gate into a no-bid (BR-004)", () => {
    const capped = weightedRecommendation({ eligibility: ELIGIBILITY_FLOOR, attractiveness: 5, delivery_feasibility: 5 }, EQUAL);
    expect(capped.weighted_score).toBeGreaterThan(CONDITIONAL_PURSUE_MIN);
    expect(capped.recommendation).toBe("needs_diligence");
    expect(capped.capped_by_eligibility).toBe(true);
    expect(capped.explanation).toContain("eligibility");
  });

  it("recommends no pursue only when every dimension is weak, never off one failing gate", () => {
    // A disqualifying eligibility score with everything else strong: diligence, not a no-bid.
    expect(weightedRecommendation({ eligibility: 1, attractiveness: 5, delivery_feasibility: 5 }, EQUAL).recommendation).toBe("needs_diligence");
    // Weak everywhere: the recommendation may say no pursue. A person still decides.
    expect(weightedRecommendation({ eligibility: 2, attractiveness: 2, delivery_feasibility: 2 }, EQUAL).recommendation).toBe("no_pursue");
    expect(weightedRecommendation({ eligibility: 1, attractiveness: 1, delivery_feasibility: 1 }, EQUAL).recommendation).toBe("no_pursue");
  });

  it("skips a dimension the judge did not score and names it", () => {
    const result = weightedRecommendation({ attractiveness: 5, delivery_feasibility: 5 }, EQUAL);
    expect(result.missing).toEqual(["eligibility"]);
    expect(result.weighted_score).toBeCloseTo(5, 5);
    expect(result.recommendation).toBe("pursue");
    expect(result.capped_by_eligibility).toBe(false);
  });

  it("weighs nothing when every weight is zero, and says so instead of guessing", () => {
    const result = weightedRecommendation({ eligibility: 5, attractiveness: 5, delivery_feasibility: 5 }, { eligibility: 0, attractiveness: 0, delivery_feasibility: 0 });
    expect(result.weighted_score).toBeNull();
    expect(result.recommendation).toBe("needs_diligence");
    expect(result.explanation).toContain("zero");
  });

  it("scores nothing when the judge was unavailable", () => {
    const result = weightedRecommendation({}, EQUAL);
    expect(result.weighted_score).toBeNull();
    expect(result.recommendation).toBe("needs_diligence");
    expect(result.missing).toHaveLength(3);
  });

  it("never explains a no-pursue as held at needs diligence", () => {
    // Found in the browser: weak everywhere AND eligibility at the floor read
    // "No pursue" beside an explanation claiming it was held at needs diligence.
    const result = weightedRecommendation({ eligibility: 1.67, attractiveness: 2.49, delivery_feasibility: 2.45 }, EQUAL);
    expect(result.recommendation).toBe("no_pursue");
    expect(result.capped_by_eligibility).toBe(false);
    expect(result.explanation).not.toContain("Held at needs diligence");
    expect(result.explanation).toContain("a person reads the gates");

    // And when the cap does bite, it says so.
    const held = weightedRecommendation({ eligibility: 2, attractiveness: 5, delivery_feasibility: 5 }, EQUAL);
    expect(held.recommendation).toBe("needs_diligence");
    expect(held.capped_by_eligibility).toBe(true);
    expect(held.explanation).toContain("Held at needs diligence");
  });

  it("puts the pursue line above the conditional line", () => {
    expect(PURSUE_MIN).toBeGreaterThan(CONDITIONAL_PURSUE_MIN);
  });
});
