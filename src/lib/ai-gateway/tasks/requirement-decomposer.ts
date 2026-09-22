import type { z } from "zod";
import { RequirementDecompositionOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-004 requirement_decomposer. Vault: 05_AI/prompts/P004_Requirement_Decomposer.md.
 * Purpose: create a complete atomic requirement inventory, including portal fields,
 * attachments, physical delivery, limits, and evaluation criteria.
 */
export interface RequirementDecomposerInput {
  documents: UntrustedText[];
  package_attested_complete: boolean;
}

export type RequirementDecompositionOutputT = z.infer<typeof RequirementDecompositionOutput>;

export const requirementDecomposerTask: AiTask<RequirementDecomposerInput, RequirementDecompositionOutputT> = {
  id: "AI-TASK-004",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: RequirementDecompositionOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Create a complete atomic requirement inventory: portal fields, attachments, physical delivery, limits, and evaluation criteria.",
        required: [
          "Split multipart questions without losing parent context.",
          "Capture response type, mandatory level, limits, and evaluation weight.",
          "Create traceability back to the exact source for every requirement.",
        ],
        prohibited: ["Treat examples as mandatory unless the source says so", "Invent evaluation weights", "Hide unparsed sections"],
      }),
      user: userPrompt({ package_attested_complete: input.package_attested_complete }, input.documents),
    };
  },
};
