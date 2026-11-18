import type { z } from "zod";
import { SupportTierRecommendationOutput } from "../task-schemas";
import type { AiTask } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-007 support_tier_recommender. Vault: 05_AI/prompts/P007_Support_Tier_Recommender.md.
 * Purpose: recommend White Glove, Standard, or Automated support tier, independently
 * of the pursuit decision.
 * Version 1.1.0 (11-14): the time to the deadline is counted in calendar days on the deadline's clock and said in the header's words (and `deadline_words` in the input), so "due later today" and "passed today" read apart.
 */
export interface SupportTierRecommenderInput {
  pursuit_context: string;
  value_and_strategic_context: string;
  complexity: string;
  /** Calendar days on the deadline's clock; 0 is the day itself, before or after the moment. */
  deadline_days_remaining: number | null;
  /** The deadline in the header's words ("Due today", "Late today", "Due in 5 days"), which tell the two 0s apart. */
  deadline_words: string | null;
  capacity_snapshot: string;
  tier_policy_summary: string;
}

export type SupportTierRecommendationOutputT = z.infer<typeof SupportTierRecommendationOutput>;

export const supportTierRecommenderTask: AiTask<SupportTierRecommenderInput, SupportTierRecommendationOutputT> = {
  id: "AI-TASK-007",
  version: "1.1.0",
  tier: "reasoning",
  temperature: 0,
  outputSchema: SupportTierRecommendationOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Recommend a White Glove, Standard, or Automated support tier for this RFP, independently of the pursuit decision.",
        required: [
          "Use the configured tier policy version — do not invent thresholds.",
          "Flag requests that exceed what the package supports.",
          "Explain capacity tradeoffs rather than silently absorbing them.",
        ],
        prohibited: ["Present the tier policy as approved when it is marked proposed or pending approval: recommend under it and say so in the rationale", "Refuse to recommend because the policy is unapproved or capacity is unknown: recommend, state the assumption", "Downgrade a deal solely for team capacity without surfacing the conflict"],
      }),
      user: userPrompt({
        pursuit_context: input.pursuit_context,
        value_and_strategic_context: input.value_and_strategic_context,
        complexity: input.complexity,
        deadline_days_remaining: input.deadline_days_remaining,
        deadline_words: input.deadline_words,
        capacity_snapshot: input.capacity_snapshot,
        tier_policy_summary: input.tier_policy_summary,
      }),
    };
  },
};
