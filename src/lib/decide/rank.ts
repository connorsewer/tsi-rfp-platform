/**
 * WO-decide item 2. Pure re-rank of the judge's scores: changing the weights must not cost another run (plan §5d).
 * The thresholds are starting values, not policy, until Nikki and the CRO set them.
 */

/** 1–5; a missing dimension is skipped. */
export type DimensionScores = Partial<Record<DimensionName, number>> & Record<string, number | undefined>;
export type DimensionName = "eligibility" | "attractiveness" | "delivery_feasibility";
export const DIMENSIONS: readonly DimensionName[] = ["eligibility", "attractiveness", "delivery_feasibility"] as const;

export type Weights = Record<DimensionName, number>;

export const PURSUE_MIN = 4;
export const CONDITIONAL_PURSUE_MIN = 3.25;
const NEEDS_DILIGENCE_MIN = 2.5;
/** BR-004: a gate never produces a no-bid on its own; it caps the recommendation at `needs_diligence`. */
export const ELIGIBILITY_FLOOR = 2;

export type Recommendation = "pursue" | "conditional_pursue" | "needs_diligence" | "no_pursue";

export interface WeightedRecommendation {
  recommendation: Recommendation;
  weighted_score: number | null;
  contributions: Array<{ dimension: DimensionName; score: number; weight: number; share: number }>;
  /** Shown, never silently dropped. */
  missing: DimensionName[];
  explanation: string;
  capped_by_eligibility: boolean;
}

/** Weights are not normalized, but the mean divides by their total, so the result stays on the 1–5 scale. */
export function weightedRecommendation(scores: DimensionScores, weights: Weights): WeightedRecommendation {
  const contributions: WeightedRecommendation["contributions"] = [];
  const missing: DimensionName[] = [];
  let weighted = 0;
  let weightTotal = 0;

  for (const dimension of DIMENSIONS) {
    const score = scores[dimension];
    if (typeof score !== "number" || Number.isNaN(score)) {
      missing.push(dimension);
      continue;
    }
    const weight = Math.max(0, weights[dimension] ?? 0);
    weighted += score * weight;
    weightTotal += weight;
    contributions.push({ dimension, score, weight, share: 0 });
  }

  if (weightTotal === 0) {
    return {
      recommendation: "needs_diligence",
      weighted_score: null,
      contributions,
      missing,
      explanation:
        contributions.length === 0
          ? "No dimension was scored, so there is nothing to weigh. A person reads the package."
          : "Every weight is zero, so there is nothing to weigh. A person reads the package.",
      capped_by_eligibility: false,
    };
  }

  const weighted_score = weighted / weightTotal;
  for (const c of contributions) c.share = (c.score * c.weight) / weighted;

  const eligibility = scores.eligibility;
  const capped_by_eligibility = typeof eligibility === "number" && eligibility <= ELIGIBILITY_FLOOR;

  const unweighted: Recommendation =
    weighted_score >= PURSUE_MIN
      ? "pursue"
      : weighted_score >= CONDITIONAL_PURSUE_MIN
        ? "conditional_pursue"
        : weighted_score >= NEEDS_DILIGENCE_MIN
          ? "needs_diligence"
          : "no_pursue";

  const held = capped_by_eligibility && unweighted !== "no_pursue" && unweighted !== "needs_diligence";
  const recommendation: Recommendation = held ? "needs_diligence" : unweighted;

  const parts = contributions
    .map((c) => `${c.dimension.replace(/_/g, " ")} ${c.score.toFixed(1)}×${c.weight}`)
    .join(", ");
  const base = `Weighted ${weighted_score.toFixed(2)} of 5 (${parts}).${missing.length ? ` Not scored: ${missing.join(", ")}.` : ""}`;
  const explanation = held
    ? `${base} Held at needs diligence because eligibility scored ${eligibility!.toFixed(1)}. A person reads the gates.`
    : capped_by_eligibility
      ? `${base} Eligibility scored ${eligibility!.toFixed(1)}; a person reads the gates before anything else.`
      : base;

  return { recommendation, weighted_score, contributions, missing, explanation, capped_by_eligibility: held };
}
