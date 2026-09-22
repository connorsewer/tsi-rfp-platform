import type { z } from "zod";
import { SmeQuestionDraftOutput } from "../task-schemas";
import type { AiTask } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-011 sme_question_drafter. Demo addition, not in the vault catalog
 * (docs/DECISIONS.md D-005). Reasoning tier. Drafts a body and status only —
 * nothing sends until Nikki approves dispatch.
 */
export interface SmeQuestionDrafterInput {
  requirement_text: string;
  open_question: string;
  domain: string;
  why_it_matters_context: string | null;
}

export type SmeQuestionDraftOutputT = z.infer<typeof SmeQuestionDraftOutput>;

export const smeQuestionDrafterTask: AiTask<SmeQuestionDrafterInput, SmeQuestionDraftOutputT> = {
  id: "AI-TASK-011",
  version: "1.0.0",
  tier: "reasoning",
  temperature: 0.2,
  outputSchema: SmeQuestionDraftOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Draft one targeted question to a subject-matter expert for a requirement the drafter could not answer from governed sources.",
        required: [
          "State exactly what is needed and why it matters to this RFP.",
          "Keep the body short enough for a busy SME to act on without reading the full RFP.",
          "Suggest a due date the SME can plausibly meet, not the RFP deadline itself.",
        ],
        prohibited: ["Send anything — this drafts a body only, for human approval before dispatch", "State or imply an answer the SME hasn't given yet"],
      }),
      user: userPrompt({
        requirement_text: input.requirement_text,
        open_question: input.open_question,
        domain: input.domain,
        why_it_matters_context: input.why_it_matters_context,
      }),
    };
  },
};
