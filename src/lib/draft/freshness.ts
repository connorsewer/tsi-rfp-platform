import type { AiGateway, JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";
import { mapLimit } from "@/lib/concurrency";
import { policy } from "@/config/policy";

/**
 * D-033. Jev reads each source a draft cites (the frozen slice the drafter read) as current or
 * likely stale. A stale read at or above `policy.drafting.stale_read_accept` lowers the draft's freshness to that
 * read, which routes it to the content owner, and names the source in an amber flag. Below
 * the line the drafter's number stands: only a decisive read moves it, so a sound answer
 * never shows a low freshness it didn't earn.
 *
 * Checked live on 16 library-style passages before building: every stale one (a 2022 SOC 2
 * period, a 2021 headcount, a 2023 insurance certificate, a 2022 account team) read 0.99 to
 * 1.00; every current one read 0.01 to 0.78, including "founded in 1970" (0.23) and an
 * undated client count (0.74). The tagging pass's out-of-date question misread those two
 * (0.81 on the founding year), so it is not reused here.
 */

export const STALE_QUESTION = "As of September 2026, is this library text current or likely stale?";
export const STALE_OPTIONS = {
  current: "Everything it states as current is likely still true in September 2026; old dates are history (founding year, 'since 1964')",
  likely_stale: "It states as current a figure, headcount, officeholder, certification or report period dated before 2025 that has probably changed",
};

/** Characters of each source the judge reads. */
const SOURCE_CHARS = 2_000;

const question: JudgeQuestion = {
  kind: "choice",
  id: "stale",
  question: STALE_QUESTION,
  options: Object.keys(STALE_OPTIONS),
  descriptions: STALE_OPTIONS,
};

export interface StaleRead {
  source_id: string;
  probability: number;
  calibrated: boolean;
}

export interface StaleCheck {
  /** Sources read stale at or above the line. */
  stale: StaleRead[];
  usages: TokenUsage[];
}

export async function staleCheck(
  gateway: Pick<AiGateway, "judge">,
  sources: Array<{ source_id: string; text: string }>,
  opts: { rfp_id: string | null; correlation_id: string },
): Promise<StaleCheck> {
  const accept = policy.drafting.stale_read_accept.value;
  const usages: TokenUsage[] = [];
  const reads = await mapLimit(sources, 4, async ({ source_id, text }): Promise<StaleRead | null> => {
    try {
      const result = await gateway.judge({ text: text.slice(0, SOURCE_CHARS) }, [question], opts);
      usages.push(result.usage);
      const answer = result.answers.find((a) => a.id === "stale");
      if (!answer || answer.kind !== "choice") return null;
      return { source_id, probability: answer.probabilities.likely_stale ?? 0, calibrated: result.calibrated };
    } catch {
      // Judge unavailable. The drafter's freshness stands for this source.
      return null;
    }
  });
  return { stale: reads.filter((r): r is StaleRead => r !== null && r.probability >= accept), usages };
}
