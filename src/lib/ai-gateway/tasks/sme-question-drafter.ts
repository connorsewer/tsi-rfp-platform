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
  requirement_id: string;
  /** The label the RFP gives the requirement ("4.01"), so the question names it the way the SME will see it. */
  requirement_label?: string | null;
  /** Solicitation text, the drafter's question and the draft so far are untrusted: fenced, never in the JSON half. */
  requirement_text: string;
  open_question: string;
  draft_excerpt: string | null;
  domain: string;
  /** Who the question goes to and what they answer for. App records. */
  recipient_context: string | null;
}

export type SmeQuestionDraftOutputT = z.infer<typeof SmeQuestionDraftOutput>;

export const smeQuestionDrafterTask: AiTask<SmeQuestionDrafterInput, SmeQuestionDraftOutputT> = {
  id: "AI-TASK-011",
  version: "1.1.0",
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
          "Name the requirement by requirement_label when one is given; never quote an id.",
        ],
        prohibited: ["Send anything — this drafts a body only, for human approval before dispatch", "State or imply an answer the SME hasn't given yet"],
      }),
      user: userPrompt({ requirement_id: input.requirement_id, requirement_label: input.requirement_label ?? null, domain: input.domain, recipient_context: input.recipient_context }, [
        { source_object_type: "requirement", source_object_id: input.requirement_id, text: input.requirement_text },
        { source_object_type: "open_question", source_object_id: input.requirement_id, text: input.open_question },
        ...(input.draft_excerpt ? [{ source_object_type: "draft_excerpt", source_object_id: input.requirement_id, text: input.draft_excerpt }] : []),
      ]),
    };
  },
};
