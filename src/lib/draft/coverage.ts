import type { JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";

/**
 * Requirement coverage read back by the judge (Jev), not self-graded by the drafter: the question
 * here rides with the draft's other judge questions (`review/binding.ts` DRAFT_QUESTIONS).
 * One `noul` over the requirement and the draft; its calibrated probability becomes the
 * profile's `requirement_coverage`. Checked on hand-made pairs before shipping: complete
 * answers read 0.86 to 0.96, a draft missing one asked-for item 0.08 to 0.13, off-topic or
 * vague drafts 0.01 to 0.02.
 *
 * Advisory like the reranker: when the judge is unavailable the drafter's number stands.
 */

export const COVERAGE_QUESTION = "Does the draft answer every part of the requirement?";

export const COVERAGE_JUDGE_QUESTION: JudgeQuestion = { kind: "noul", id: "coverage", question: COVERAGE_QUESTION };

export interface CoverageRead {
  probability: number;
  calibrated: boolean;
  usage: TokenUsage;
}
