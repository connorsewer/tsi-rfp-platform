"use client";

import { useState } from "react";
import { label } from "@/components/rfp/labels";
import { DIMENSIONS, weightedRecommendation, type DimensionName, type Weights } from "@/lib/decide/rank";

/**
 * decide.md What-if. The judge scored the package once; these sliders re-weight those
 * scores and re-rank live. `weightedRecommendation` is pure, so no model runs and
 * nothing is written.
 */
export function WeightSliders({
  scores,
  initialWeights,
  judgeAdapter,
  systemRecommendation,
}: {
  scores: Partial<Record<DimensionName, number>>;
  initialWeights: Weights;
  judgeAdapter: string | null;
  systemRecommendation: string;
}) {
  const [weights, setWeights] = useState<Weights>(initialWeights);
  const ranked = weightedRecommendation(scores, weights);
  const scored = DIMENSIONS.filter((d) => typeof scores[d] === "number");

  if (scored.length === 0) {
    return <p className="text-[13px] text-pretty text-muted-foreground">The judge didn&rsquo;t score this package, so there is nothing to re-weight.</p>;
  }

  const moved = DIMENSIONS.some((d) => weights[d] !== initialWeights[d]);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-x-4 gap-y-2 text-[13px] sm:grid-cols-[10rem_minmax(0,1fr)_3rem]">
        {DIMENSIONS.map((dimension) => {
          const score = scores[dimension];
          const id = `weight_${dimension}`;
          return (
            <div key={dimension} className="contents">
              <label htmlFor={id} className="flex items-baseline justify-between gap-2">
                {label(dimension)}
                <span className="text-xs text-muted-foreground tabular-nums">{typeof score === "number" ? score.toFixed(2) : "not scored"}</span>
              </label>
              <input
                id={id}
                type="range"
                min={0}
                max={3}
                step={0.25}
                value={weights[dimension]}
                disabled={typeof score !== "number"}
                onChange={(e) => setWeights({ ...weights, [dimension]: Number(e.target.value) })}
                className="h-4 w-full cursor-pointer accent-[var(--activity)] disabled:cursor-not-allowed disabled:opacity-50"
              />
              <output htmlFor={id} className="text-right tabular-nums text-muted-foreground">
                ×{weights[dimension].toFixed(2)}
              </output>
            </div>
          );
        })}
      </div>
      <p className="text-[13px] text-pretty">
        Under these weights: <b className="font-medium">{label(ranked.recommendation).toLowerCase()}</b>
        {ranked.weighted_score !== null && <span className="text-muted-foreground tabular-nums">, {ranked.weighted_score.toFixed(2)} of 5</span>}.{" "}
        <span className="text-muted-foreground">
          {ranked.recommendation === systemRecommendation ? "Same as the system recommendation." : `The system recommendation stays ${label(systemRecommendation).toLowerCase()}; this view changes nothing on the record.`}
        </span>
      </p>
      <p className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {judgeAdapter ? `Scored by ${label(judgeAdapter)}.` : "No judge adapter recorded."}
        {moved && (
          <button type="button" onClick={() => setWeights(initialWeights)} className="text-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus">
            Back to the policy weights
          </button>
        )}
      </p>
    </div>
  );
}
