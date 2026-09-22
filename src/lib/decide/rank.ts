/**
 * WO-decide item 2. Weighted re-rank of the judge's dimension scores.
 *
 * Pure. No model call, no database, no clock — the UI sliders call this on every
 * drag and the self-check calls it with two weight sets. The judge scored the
 * package once (plan §5d); changing what leadership cares about must not cost
 * another run.
 *
 * ponytail: the four thresholds below are starting values, not policy. They came
 * from reading decision_model.yaml's bands, nothing more. Nikki and the CRO set
 * the real lines; `src/config/policy.ts` carries the weights that reach them
 * first. Upgrade path: move these into policy.decision once a number is approved.
 */

/** 1–5 per dimension, as the judge scored them. A missing dimension is skipped. */
export type DimensionScores = Partial<Record<DimensionName, number>> & Record<string, number | undefined>;
export type DimensionName = "eligibility" | "attractiveness" | "delivery_feasibility";
export const DIMENSIONS: readonly DimensionName[] = ["eligibility", "attractiveness", "delivery_feasibility"] as const;

export type Weights = Record<DimensionName, number>;

/** Weighted mean at or above this: pursue. */
export const PURSUE_MIN = 4;
/** At or above this: pursue, with the conditions named. */
export const CONDITIONAL_PURSUE_MIN = 3.25;
/** At or above this: the package does not settle it; do the diligence. */
export const NEEDS_DILIGENCE_MIN = 2.5;
/**
 * Eligibility at or below this caps the recommendation at `needs_diligence`.
 * BR-004: a gate never produces a no-bid on its own. A person reads the gate.
 */
export const ELIGIBILITY_FLOOR = 2;

export type Recommendation = "pursue" | "conditional_pursue" | "needs_diligence" | "no_pursue";

export interface WeightedRecommendation {
  recommendation: Recommendation;
  /** Weighted mean on the 1–5 scale. Null when nothing could be weighed. */
  weighted_score: number | null;
  /** Per dimension: the score, its weight, and its share of the mean. */
  contributions: Array<{ dimension: DimensionName; score: number; weight: number; share: number }>;
  /** Dimensions with no score. Shown, never silently dropped. */
  missing: DimensionName[];
  /** One line a person can read out. */
  explanation: string;
  /** True when the eligibility floor held the recommendation down. */
  capped_by_eligibility: boolean;
}

/**
 * Re-ranks a scored package under one set of weights.
 *
 * Weights are not normalized on input — a slider set of {2, 1, 1} means
 * eligibility counts double — but the mean divides by the weight total, so the
 * result stays on the 1–5 scale the judge used.
 */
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

  // An eligibility problem is never resolved by arithmetic. It holds the
  // recommendation at needs_diligence and it never pushes one down to no_pursue.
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

/** The three weight sliders, seeded from policy. Kept here so the client component imports one thing. */
export function weightsFrom(values: Partial<Weights> | undefined, fallback: Weights): Weights {
  return {
    eligibility: values?.eligibility ?? fallback.eligibility,
    attractiveness: values?.attractiveness ?? fallback.attractiveness,
    delivery_feasibility: values?.delivery_feasibility ?? fallback.delivery_feasibility,
  };
}
