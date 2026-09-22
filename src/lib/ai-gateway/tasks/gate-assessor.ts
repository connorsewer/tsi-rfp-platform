import type { z } from "zod";
import { GateAssessmentsOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-005 gate_assessor. Vault: 05_AI/prompts/P005_Gate_Assessor.md.
 * Purpose: identify candidate blockers and conditions that require human resolution.
 */
export interface GateAssessorInput {
  /** Solicitation text: fenced as untrusted (rule 6). source_object_id is the requirement_id the model must echo. */
  requirements: UntrustedText[];
  /** TSI's own registry facts: trusted application records. */
  tsi_facts: Array<{ fact_id: string; text: string }>;
}

export type GateAssessmentsOutputT = z.infer<typeof GateAssessmentsOutput>;

export const gateAssessorTask: AiTask<GateAssessorInput, GateAssessmentsOutputT> = {
  id: "AI-TASK-005",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: GateAssessmentsOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Identify candidate blockers and conditions in the requirements below that require human resolution. Never finalize a disposition.",
        required: [
          "Use candidate language — classification is a recommendation, not a final disposition.",
          "Separate absent capability, uncertain evidence, exception possibility, and commercial unattractiveness.",
          "Escalate any security, compliance, legal, or pricing claim rather than assessing it yourself.",
        ],
        prohibited: ["Finalize fail/no-bid", "Treat a low-confidence answer as proof of noncompliance", "Rely solely on historical proposals"],
      }),
      user: userPrompt(
        { tsi_facts: input.tsi_facts, note: "Each untrusted segment below is one requirement; its source_object_id is the requirement_id to return." },
        input.requirements,
      ),
    };
  },
};
