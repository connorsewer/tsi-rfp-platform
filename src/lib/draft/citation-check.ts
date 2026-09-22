import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { content_items, response_items, type GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { routingFor } from "./confidence";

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

/** Sources per claim. Beyond three the judge cost stops buying confidence (spike). */
export const MAX_SOURCES_PER_CLAIM = 3;
const SOURCE_CHARS = 2_000;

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
  source_support: number;
  /** Judge calls made. One per claim-source pair. */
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

  const flags: GovernanceFlag[] = [];
  const greenClaims = new Set<string>();
  let calls = 0;
  let cost_usd = 0;
  let input_tokens = 0;
  let output_tokens = 0;

  for (const claim of item.claims) {
    for (const source_id of claim.source_ids.slice(0, MAX_SOURCES_PER_CLAIM)) {
      const source = db.select().from(content_items).where(eq(content_items.content_item_id, source_id)).get();
      if (!source) {
        flags.push({ kind: "citation_check", verdict: "amber", claim_text: claim.claim_text, source_id, detail: "The cited library item is gone. Nobody checked this claim." });
        continue;
      }
      // One state, one question (spike: `noul` added nothing next to the choice).
      const result = await gateway.judge(
        { claim: claim.claim_text, source_passage: `${source.title}\n${source.content_text_or_reference}`.slice(0, SOURCE_CHARS) },
        [question],
        { rfp_id: item.rfp_id, correlation_id },
      );
      calls += 1;
      cost_usd += result.usage.cost_usd ?? 0;
      input_tokens += result.usage.input_tokens;
      output_tokens += result.usage.output_tokens;

      const answer = result.answers.find((a) => a.id === "citation");
      if (!answer || answer.kind !== "choice") {
        flags.push({ kind: "citation_check", verdict: "amber", claim_text: claim.claim_text, source_id, detail: "The judge returned no answer for this pair.", calibrated: result.calibrated });
        continue;
      }
      const probability = answer.probabilities[answer.choice] ?? 0;
      const verdict = verdictFor(answer.choice, probability, accept);
      if (verdict === "green") greenClaims.add(claim.claim_text);
      flags.push({
        kind: "citation_check",
        verdict,
        claim_text: claim.claim_text,
        source_id,
        probability,
        calibrated: result.calibrated,
        detail: `Read as "${answer.choice.replace(/_/g, " ")}" at ${probability.toFixed(2)}${result.calibrated ? "" : " (estimated, not calibrated)"}. Accept line ${accept.toFixed(2)} in ${source.title}.`,
      });
    }
  }

  const source_support = item.claims.length === 0 ? 0 : greenClaims.size / item.claims.length;
  const profile = item.confidence_profile ? { ...item.confidence_profile, source_support } : null;
  // Source support just moved, so the routing moves with it (WO item 4).
  // A human may already have moved this item on; the check never pulls it back.
  const reroutable = item.status === "drafted" || item.status === "needs_domain_review";
  const routing = profile && reroutable ? routingFor(profile, policy) : null;

  db.update(response_items)
    .set({
      // This module owns citation_check flags only; other kinds survive a re-run.
      governance_flags: [...item.governance_flags.filter((f) => f.kind !== "citation_check"), ...flags],
      confidence_profile: profile,
      ...(routing ? { status: routing.status, required_domain_reviews: [...new Set([...item.required_domain_reviews, ...routing.required_reviews])] } : {}),
    })
    .where(eq(response_items.response_item_id, response_item_id))
    .run();

  return { flags, source_support, calls, cost_usd, input_tokens, output_tokens };
}
