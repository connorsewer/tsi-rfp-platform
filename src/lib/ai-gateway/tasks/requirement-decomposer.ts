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
  version: "1.1.0",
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
          "Create traceability back to the exact source for every requirement: cite the chunk locator shown in brackets before the text (e.g. [page 7], [Privacy & Security row 4]).",
          "A questionnaire row with its own identifier (e.g. 4.01, M-3) is one requirement of kind question, even when it is phrased as a statement to confirm; keep its identifier as source_label and its wording as requirement_text.",
          "Skip page headers, footers, page numbers, confidentiality banners, document titles, sheet title rows, column labels and blank cells: they are not requirements. Text that gives context but asks nothing gets kind boilerplate.",
          "required_artifacts lists the documents a bidder hands over as a file: a form to fill in or sign, a pricing page, a certificate, a license, a resume. Name each once, by the name the RFP gives it. An obligation, a performance standard or a promise is a requirement, not an artifact.",
          "category is one of: security, privacy, compliance, legal, contractual, pricing, experience, references, implementation, reporting, operations, staffing, insurance, certification, licensing, geography, submission_condition, instructions, other.",
        ],
        prohibited: ["Treat examples as mandatory unless the source says so", "Invent evaluation weights", "Hide unparsed sections", "Emit a header, footer or title as a requirement"],
      }),
      user: userPrompt({ package_attested_complete: input.package_attested_complete }, input.documents),
    };
  },
};
