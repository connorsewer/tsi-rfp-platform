import type { AiGateway, JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";
import { advisory, readNoul } from "@/lib/ai-gateway/judge-read";
import { plainText } from "@/lib/text/rich";

/**
 * Requirement coverage read back by the judge (Jev), not self-graded by the drafter.
 * One `noul` over the requirement and the draft; its calibrated probability becomes the
 * profile's `requirement_coverage`. Checked on hand-made pairs before shipping: complete
 * answers read 0.86 to 0.96, a draft missing one asked-for item 0.08 to 0.13, off-topic or
 * vague drafts 0.01 to 0.02.
 *
 * Advisory like the reranker: when the judge is unavailable the drafter's number stands.
 */

export const COVERAGE_QUESTION = "Does the draft answer every part of the requirement?";

export const COVERAGE_JUDGE_QUESTION: JudgeQuestion = { kind: "noul", id: "coverage", question: COVERAGE_QUESTION };
const question = COVERAGE_JUDGE_QUESTION;

export interface CoverageRead {
  probability: number;
  calibrated: boolean;
  usage: TokenUsage;
}

export async function coverageCheck(
  gateway: Pick<AiGateway, "judge">,
  requirement_text: string,
  response_text: string,
  opts: { rfp_id: string | null; correlation_id: string },
): Promise<CoverageRead | null> {
  return (
    (await advisory(async () => {
      const result = await gateway.judge({ requirement: requirement_text, draft: plainText(response_text) }, [question], { ...opts, cache: true, feature: "coverage" });
      const probability = readNoul(result, "coverage");
      return probability === null ? null : { probability, calibrated: result.calibrated, usage: result.usage };
    })) ?? null
  );
}
