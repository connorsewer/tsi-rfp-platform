import type { AiGateway, JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";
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

const question: JudgeQuestion = { kind: "noul", id: "coverage", question: COVERAGE_QUESTION };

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
  try {
    const result = await gateway.judge({ requirement: requirement_text, draft: plainText(response_text) }, [question], opts);
    const answer = result.answers.find((a) => a.id === "coverage");
    if (!answer || answer.kind !== "noul") return null;
    return { probability: answer.probability, calibrated: result.calibrated, usage: result.usage };
  } catch {
    return null;
  }
}
