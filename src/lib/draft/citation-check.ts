import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { requirements, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import { mapLimit } from "@/lib/concurrency";
import { bindingCheck } from "@/lib/review/binding";
import { policy } from "@/config/policy";
import { REVIEWS, routingFor } from "./confidence";
import { coverageCheck } from "./coverage";
import { staleCheck } from "./freshness";
import { frozenSourcesFor } from "./sources";
import { readChoice } from "@/lib/ai-gateway/judge-read";

/**
 * WO-draft item 3. Every claim is read back against the sources it cites
 * (plan §5d). The question and the three option descriptions are verbatim from
 * the spike (docs/spikes/typesafe-citation-check-2026-09-22.md) — they are what
 * scored 11 of 12 on real Saskatchewan answers, so they are not reworded here.
 *
 * Nothing is rejected: a red flag is a flag, and a person decides.
 */

export const CITATION_QUESTION = "How does the source passage relate to the claim?";
export const CITATION_OPTIONS = ["supports", "contradicts", "says_nothing"] as const;
export const CITATION_DESCRIPTIONS: Record<string, string> = {
  supports: "The passage states the claim or directly implies that it is true",
  contradicts: "The passage states the opposite of the claim or implies it is false",
  says_nothing: "The passage does not address what the claim asserts, either way",
};

/** Review labels `routingFor` derives from the confidence profile. */
const PROFILE_REVIEWS = new Set<string>(Object.values(REVIEWS));

/** A claim whose read failed. Run checks again to read it. */
export const NOT_CHECKED = "Not checked: the read of this claim against its source didn't come back. Run the checks again to read it.";

/** Judge calls in flight at once for one draft. */
const JUDGE_CONCURRENCY = 4;

/** Sources per claim. Beyond three the judge cost stops buying confidence (spike). */
export const MAX_SOURCES_PER_CLAIM = 3;

const question: JudgeQuestion = {
  kind: "choice",
  id: "citation",
  question: CITATION_QUESTION,
  options: [...CITATION_OPTIONS],
  descriptions: CITATION_DESCRIPTIONS,
};

/** WO item 3: green needs "supports" at or above the accept line, red needs "contradicts". */
export function verdictFor(choice: string, probability: number, accept: number): GovernanceFlag["verdict"] {
  if (probability < accept) return "amber";
  if (choice === "supports") return "green";
  if (choice === "contradicts") return "red";
  return "amber";
}

export interface CitationCheckResult {
  flags: GovernanceFlag[];
  /** Share of claims with a green read. 1 when `no_claims`: nothing was checked, so read `no_claims`, not this. */
  source_support: number;
  /** The draft cited nothing. Not the same as every claim failing; routing says which (day review L9). */
  no_claims: boolean;
  /** The judge's read of whether the draft answers every part of the requirement. Null when it did not run. */
  requirement_coverage: number | null;
  /** Judge calls made. One per claim-source pair, one coverage read, one stale read per cited source. */
  calls: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export async function checkCitations(
  db: Db,
  gateway: AiGateway,
  response_item_id: string,
  correlation_id: string,
): Promise<CitationCheckResult> {
  const item = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!item) throw new Error(`checkCitations: no response item ${response_item_id}`);
  const accept = policy.drafting.citation_check_accept.value;
  // The judge reads the frozen slice the drafter read, never the live row (audit A13).
  const frozen = item.retrieval_snapshot_id ? frozenSourcesFor(db, item.retrieval_snapshot_id) : null;
  const sliceById = new Map((frozen?.sources ?? []).map((s) => [s.source_object_id, s.text] as const));
  const titleById = new Map((frozen?.used ?? []).map((s) => [s.content_item_id, s.title] as const));
  const staleIds = new Set((frozen?.stale ?? []).map((s) => s.content_item_id));

  const greenClaims = new Set<string>();
  let calls = 0;
  let cost_usd = 0;
  let input_tokens = 0;
  let output_tokens = 0;
  const add = (usage: { cost_usd: number | null; input_tokens: number; output_tokens: number }) => {
    calls += 1;
    cost_usd += usage.cost_usd ?? 0;
    input_tokens += usage.input_tokens;
    output_tokens += usage.output_tokens;
  };

  const pairs = item.claims.flatMap((claim) => claim.source_ids.slice(0, MAX_SOURCES_PER_CLAIM).map((source_id) => ({ claim, source_id })));
  const requirement = db.select({ text: requirements.requirement_text }).from(requirements).where(eq(requirements.requirement_id, item.requirement_id)).get();
  const opts = { rfp_id: item.rfp_id, correlation_id };

  // The pairs and the coverage read are independent judge calls, so they run side by side.
  const [flags, coverage, stale, binding] = await Promise.all([
    mapLimit(pairs, JUDGE_CONCURRENCY, async ({ claim, source_id }): Promise<GovernanceFlag> => {
      const passage = sliceById.get(source_id);
      if (!passage) {
        const detail = staleIds.has(source_id)
          ? "The library text changed or was removed after the draft was written. Nobody checked this claim."
          : "The cited item is not in the frozen set the drafter saw. Nobody checked this claim.";
        return { kind: "citation_check", verdict: "amber", claim_text: claim.claim_text, source_id, detail };
      }
      // One state, one question (spike: `noul` added nothing next to the choice).
      let result;
      try {
        result = await gateway.judge({ claim: claim.claim_text, source_passage: passage }, [question], { ...opts, cache: true });
      } catch {
        // Audit A-04: one failed read marks that claim, never the whole draft (which is already saved).
        return { kind: "citation_check", verdict: "amber", claim_text: claim.claim_text, source_id, detail: NOT_CHECKED };
      }
      add(result.usage);

      const answer = readChoice(result, "citation");
      if (!answer) {
        return { kind: "citation_check", verdict: "amber", claim_text: claim.claim_text, source_id, detail: "The judge returned no answer for this pair.", calibrated: result.calibrated };
      }
      const probability = answer.probability;
      const verdict = verdictFor(answer.choice, probability, accept);
      if (verdict === "green") greenClaims.add(claim.claim_text);
      return {
        kind: "citation_check",
        verdict,
        claim_text: claim.claim_text,
        source_id,
        probability,
        calibrated: result.calibrated,
        detail: `Read as "${answer.choice.replace(/_/g, " ")}" at ${probability.toFixed(2)}${result.calibrated ? "" : " (estimated, not calibrated)"}. Accept line ${accept.toFixed(2)} in ${titleById.get(source_id) ?? source_id}.`,
      };
    }),
    requirement ? coverageCheck(gateway, requirement.text, item.response_text, opts) : Promise.resolve(null),
    staleCheck(db, gateway, [...new Set(pairs.map((p) => p.source_id))].flatMap((id) => (sliceById.has(id) ? [{ source_id: id, text: sliceById.get(id)! }] : [])), opts),
    // D-044: read here so the review queue can order by it without a call of its own.
    requirement ? bindingCheck(gateway, requirement.text, item.response_text, opts) : Promise.resolve(null),
  ]);
  if (coverage) add(coverage.usage);
  if (binding) add(binding.usage);
  for (const usage of stale.usages) add(usage);
  // D-034: a source Jev reads as stale gets an amber flag naming it, and lowers freshness below.
  for (const read of stale.stale) {
    const title = titleById.get(read.source_id) ?? read.source_id;
    flags.push({
      kind: "citation_check",
      verdict: "amber",
      claim_text: title,
      source_id: read.source_id,
      probability: read.probability,
      calibrated: read.calibrated,
      detail: `${title} reads as likely out of date (${read.probability.toFixed(2)}${read.calibrated ? "" : ", estimated"}). Check it with its owner before relying on it.`,
    });
  }

  const no_claims = item.claims.length === 0;
  const source_support = no_claims ? 1 : greenClaims.size / item.claims.length;
  const requirement_coverage = coverage?.probability ?? null;
  const staleness = Math.max(0, ...stale.stale.map((r) => r.probability));
  const freshness = stale.stale.length > 0 && item.confidence_profile ? Math.min(item.confidence_profile.freshness, 1 - staleness) : null;
  const profile = item.confidence_profile
    ? {
        ...item.confidence_profile,
        ...(no_claims ? {} : { source_support }),
        ...(requirement_coverage === null ? {} : { requirement_coverage }),
        ...(freshness === null ? {} : { freshness }),
      }
    : item.confidence_profile;
  // Source support and coverage just moved, so the routing moves with it (WO item 4).
  // A human may already have moved this item on; the check never pulls it back.
  const reroutable = item.status === "drafted" || item.status === "needs_domain_review";
  const routing = profile && reroutable ? routingFor(profile, policy, { claims: item.claims.length }) : null;

  db.update(response_items)
    .set({
      // This module owns citation_check flags only; other kinds survive a re-run.
      governance_flags: [...item.governance_flags.filter((f) => f.kind !== "citation_check"), ...flags],
      confidence_profile: profile,
      // The profile's own review labels are re-derived from the judged numbers; the drafter's domain names stay.
      ...(routing ? { status: routing.status, required_domain_reviews: [...new Set([...item.required_domain_reviews.filter((r) => !PROFILE_REVIEWS.has(r)), ...routing.required_reviews])] } : {}),
    })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();

  return { flags, source_support, requirement_coverage, no_claims, calls, cost_usd, input_tokens, output_tokens };
}
