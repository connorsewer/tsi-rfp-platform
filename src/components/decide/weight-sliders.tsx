"use client";

import { useState } from "react";
import { label } from "@/components/rfp/labels";
import { DIMENSIONS, weightedRecommendation, type DimensionName, type Weights } from "@/lib/decide/rank";

/**
 * The judge scored the package once. These sliders re-weight those scores and
 * re-rank live — `weightedRecommendation` is pure, so no model is called and
 * nothing is written. Moving a slider changes what leadership cares about, not
 * the evidence, and the page says so.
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
    return (
      <p className="text-sm text-muted-foreground">
        The judge did not score this package, so there is nothing to re-weight. The four summaries above are the whole
        picture, and the model&apos;s recommendation of {label(systemRecommendation).toLowerCase()} stands on them.
      </p>
    );
  }

  const unchanged = ranked.recommendation === systemRecommendation;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="grid gap-4">
        {DIMENSIONS.map((dimension) => {
          const score = scores[dimension];
          const contribution = ranked.contributions.find((c) => c.dimension === dimension);
          return (
            <div key={dimension} className="grid gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor={`weight_${dimension}`} className="text-sm font-semibold">
                  {label(dimension)}
                </label>
                <span className="text-xs text-muted-foreground">
                  {typeof score === "number" ? (
                    <>
                      scored <span className="font-semibold tabular-nums text-foreground">{score.toFixed(2)}</span> of 5
                    </>
                  ) : (
                    "not scored"
                  )}
                  {contribution ? <> · {Math.round(contribution.share * 100)}% of the weighted result</> : null}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <input
                  id={`weight_${dimension}`}
                  type="range"
                  min={0}
                  max={3}
                  step={0.25}
                  value={weights[dimension]}
                  disabled={typeof score !== "number"}
                  onChange={(event) => setWeights({ ...weights, [dimension]: Number(event.target.value) })}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-sm bg-border accent-[var(--accent-strong)] outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
                  aria-describedby={`weight_${dimension}_value`}
                />
                <output id={`weight_${dimension}_value`} htmlFor={`weight_${dimension}`} className="w-12 shrink-0 text-right text-sm font-semibold tabular-nums">
                  ×{weights[dimension].toFixed(2)}
                </output>
              </div>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => setWeights(initialWeights)}
          className="justify-self-start rounded-sm text-sm font-semibold text-[var(--accent-strong)] underline underline-offset-4 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
          Back to the policy weights
        </button>
      </div>

      <div className="grid content-start gap-2 rounded-lg border border-border bg-muted/40 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Under these weights</p>
        <p className="text-2xl font-semibold leading-tight">{label(ranked.recommendation)}</p>
        <p className="text-sm tabular-nums text-muted-foreground">
          {ranked.weighted_score === null ? "Nothing to weigh" : `${ranked.weighted_score.toFixed(2)} of 5`}
        </p>
        <p className="text-pretty text-sm text-muted-foreground">{ranked.explanation}</p>
        {!unchanged && (
          <p className="text-pretty text-sm">
            The model recommended <span className="font-semibold">{label(systemRecommendation).toLowerCase()}</span>. Re-weighting
            changes this view, not the record — the decision below is what gets written.
          </p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {judgeAdapter ? `Scored by ${label(judgeAdapter)}.` : "No judge adapter recorded."} Re-ranking runs in the browser; no
          model is called.
        </p>
      </div>
    </div>
  );
}
