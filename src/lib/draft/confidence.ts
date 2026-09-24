import type { policy as Policy } from "@/config/policy";
import type { ConfidenceProfile } from "@/lib/ai-gateway/task-schemas";

/**
 * WO-draft item 4. Pure. Vault 05_AI/02: five numbers, each with its own
 * threshold and its own route. They are never averaged into one score — a draft
 * that is well sourced but over-promising still has to reach legal.
 */

export type Band = "low" | "medium" | "high";

/** Thresholds are fixed copy from the work order: low < 0.6, medium < 0.8, high. */
export function bandFor(value: number): Band {
  if (value < 0.6) return "low";
  if (value < 0.8) return "medium";
  return "high";
}

/**
 * AI plan phase 1. The one number shown for an answer is its weakest checked dimension, never the
 * drafter's own `overall`: a model grading its own draft read as "Confidence: high" to reviewers.
 * Source support is left out when the draft cites nothing (routing says so in words instead).
 */
export function weakestCheck(profile: ConfidenceProfile, opts: { claims?: number } = {}): number {
  const dims = [profile.requirement_coverage, profile.freshness, profile.promise_risk];
  if (opts.claims !== 0) dims.push(profile.source_support);
  return Math.min(...dims);
}

/** Review names are enum-ish strings; the UI runs them through `label()`. */
export const REVIEWS = {
  domain: "domain_review",
  content_owner: "content_owner_review",
  ops_or_legal: "ops_or_legal_review",
  redraft: "return_to_drafting",
} as const;

export interface RoutingOutcome {
  /** Empty when every dimension clears its threshold. */
  required_reviews: string[];
  /** One line per required review, naming the number and the threshold. */
  reasons: Array<{ review: string; because: string }>;
  /** Never `approved` or `final`: approval lives in the review module. */
  status: "drafted" | "needs_domain_review";
}

const below = (dimension: string, value: number, min: number) =>
  `${dimension} ${value.toFixed(2)} is below ${min.toFixed(2)}.`;

/** `claims: 0` means nothing was cited, so source support has nothing to measure and the reason says so. */
export function routingFor(profile: ConfidenceProfile, policy: typeof Policy, opts: { claims?: number } = {}): RoutingOutcome {
  const d = policy.drafting;
  const reasons: RoutingOutcome["reasons"] = [];
  if (opts.claims === 0) reasons.push({ review: REVIEWS.domain, because: "No claims to check. The draft cites no source." });
  else if (profile.source_support < d.source_support_min.value)
    reasons.push({ review: REVIEWS.domain, because: below("Source support", profile.source_support, d.source_support_min.value) });
  if (profile.freshness < d.freshness_min.value)
    reasons.push({ review: REVIEWS.content_owner, because: below("Freshness", profile.freshness, d.freshness_min.value) });
  if (profile.promise_risk < d.promise_risk_min.value)
    reasons.push({ review: REVIEWS.ops_or_legal, because: below("Promise risk", profile.promise_risk, d.promise_risk_min.value) });
  if (profile.requirement_coverage < d.requirement_coverage_min.value)
    reasons.push({ review: REVIEWS.redraft, because: below("Requirement coverage", profile.requirement_coverage, d.requirement_coverage_min.value) });

  return {
    required_reviews: reasons.map((r) => r.review),
    reasons,
    status: reasons.length > 0 ? "needs_domain_review" : "drafted",
  };
}
