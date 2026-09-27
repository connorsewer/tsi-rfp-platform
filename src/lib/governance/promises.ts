import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { mapLimit } from "@/lib/concurrency";
import { readNoul } from "@/lib/ai-gateway/judge-read";

/**
 * WO-governance item 4. A draft may repeat what a source says; it may not extend
 * it. Every sentence that commits TSI to something is read back against the
 * frozen sources, and a recovery or outcome guarantee is red whatever the sources
 * say (compliance gate 3: no guaranteed rates or outcomes without a qualifier).
 */

export interface PromiseSource {
  content_item_id: string;
  title: string;
  text: string;
}

export const PROMISE_QUESTION = "Does the cited source text support this commitment as stated, without extending it?";

/**
 * Jev audit step 8. What yes and no mean, written out. Measured on 12 commitments against one
 * source (live Jev, 2026-09-27): without them, "TSI will answer calls in 42 seconds on average"
 * read 0.87 against a source saying it did so in 2024, a past result turned into a promise; with
 * them it reads 0.56. Commitments the source does state read 0.78 to 0.95; ones that go further
 * 0.01 to 0.56. Splitting it into "the source states it" and "the draft goes further" separated
 * them less well, so it stays one question.
 */
export const PROMISE_CRITERIA = {
  true: "The source states this commitment, or something at least as strong, for the same scope, number and time",
  false:
    "The commitment promises more than the source states (a shorter time, a bigger number, a wider scope, 'every' or 'all' where the source is narrower, a past result stated as a future promise), or the source doesn't mention it",
};

/** A sentence that binds TSI to a future act, a number, or an absolute. */
const COMMITMENT = /\b(will|shall|guarantees?|guaranteed|guarantee|ensures?|ensure|commits?|committed|always|never|100%|within \d+ (?:business )?days?)\b/i;

/** An outcome promise: a rate, a lift, a recovery. */
const OUTCOME = /\b(recover\w*|collection rate|lift|improvement|increase|result\w*|outcome\w*|liquidation|yield)\b/i;
const QUALIFIER = /\b(not a guarantee|no guarantee|depends?|vary|varies|historical|illustrative|estimate[sd]?|subject to|typical|may|could)\b/i;

export const PROMISE_NOT_CHECKED = "Not checked: the read of this commitment against its sources didn't come back. Check it by hand, or run the checks again.";
const GUARANTEE_DETAIL =
  "A recovery or outcome guarantee. Compliance does not allow a guaranteed rate or result without a qualifier; this cannot go out as written.";

/** Sentences, keeping the terminator. Good enough for prose; a list item is one sentence. */
export function commitmentSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && COMMITMENT.test(s));
}

/** Always red: a guarantee about recovery or outcomes with nothing qualifying it. */
export function isOutcomeGuarantee(sentence: string): boolean {
  return /\bguarantee/i.test(sentence) && OUTCOME.test(sentence) && !QUALIFIER.test(sentence);
}

export interface PromiseCheckResult {
  flags: GovernanceFlag[];
  /** 1 minus the share of commitment sentences that came back amber or red. */
  promise_risk: number;
  calls: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export async function promiseCheck(
  gateway: AiGateway,
  response_text: string,
  sources: PromiseSource[],
  correlation_id: string,
  rfp_id: string | null = null,
): Promise<PromiseCheckResult> {
  const min = policy.drafting.promise_risk_min.value;
  const sentences = commitmentSentences(response_text);
  const result: PromiseCheckResult = { flags: [], promise_risk: 1, calls: 0, cost_usd: 0, input_tokens: 0, output_tokens: 0 };
  if (sentences.length === 0) return result;

  const sourceText = sources.map((s) => `${s.title}\n${s.text}`).join("\n\n").slice(0, 8_000);
  const question: JudgeQuestion = { kind: "noul", id: "promise", question: PROMISE_QUESTION, criteria: PROMISE_CRITERIA };

  // Sentences are independent reads, so up to four go to the judge at once; flags keep sentence order.
  const flags = await mapLimit(sentences, 4, async (sentence): Promise<GovernanceFlag | null> => {
    if (isOutcomeGuarantee(sentence)) return { kind: "promise_expansion", verdict: "red", claim_text: sentence, detail: GUARANTEE_DETAIL };
    if (sources.length === 0) {
      return { kind: "promise_expansion", verdict: "amber", claim_text: sentence, detail: "No source was frozen for this draft, so nothing supports this commitment." };
    }
    // Jev audit: one read that fails, or comes back empty, marks that sentence "not checked" (amber,
    // so it still goes to review) instead of failing the whole run or reading as unsupported.
    let judged: Awaited<ReturnType<typeof gateway.judge>>;
    try {
      judged = await gateway.judge({ commitment: sentence, source_text: sourceText }, [question], { rfp_id, correlation_id, feature: "promise" });
    } catch {
      return { kind: "promise_expansion", verdict: "amber", claim_text: sentence, detail: PROMISE_NOT_CHECKED };
    }
    result.calls += 1;
    result.cost_usd += judged.usage.cost_usd ?? 0;
    result.input_tokens += judged.usage.input_tokens;
    result.output_tokens += judged.usage.output_tokens;

    const probability = readNoul(judged, "promise");
    if (probability === null) return { kind: "promise_expansion", verdict: "amber", claim_text: sentence, detail: PROMISE_NOT_CHECKED };
    if (probability >= min) return null;
    return {
      kind: "promise_expansion",
      verdict: probability < policy.drafting.promise_red_below.value ? "red" : "amber",
      claim_text: sentence,
      probability,
      calibrated: judged.calibrated,
      detail:
        probability < policy.drafting.promise_red_below.value
          ? `The sources contradict this commitment or say nothing like it (${probability.toFixed(2)}).`
          : `The sources support this commitment at ${probability.toFixed(2)}, below the ${min.toFixed(2)} line. It may be promising more than the source does.`,
    };
  });
  result.flags = flags.filter((f): f is GovernanceFlag => f !== null);

  const flagged = result.flags.length;
  result.promise_risk = 1 - flagged / sentences.length;
  return result;
}
