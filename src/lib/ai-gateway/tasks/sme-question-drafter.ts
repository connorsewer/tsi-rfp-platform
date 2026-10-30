import type { z } from "zod";
import { SmeQuestionDraftOutput } from "../task-schemas";
import type { AiTask } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";
import { EXPERT_QUESTION_MAX_WORDS, EXPERT_SUBJECT_MAX_WORDS } from "@/lib/governance/expert-text";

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
  version: "1.2.0",
  tier: "reasoning",
  temperature: 0.2,
  outputSchema: SmeQuestionDraftOutput,
  tools: [],
  buildPrompt(input) {
    return {
      // D-336: experts in operations or IT get these with no RFP in front of them, and answer what
      // is easy to answer. A yes, a number or a name is easy; five paragraphs are not.
      system: systemPrompt({
        purpose: "Draft one short question to a TSI expert, about a requirement the draft could not answer from what TSI has on file.",
        required: [
          `Write the body in plain English for someone in operations or IT who has not read the RFP: short sentences, common words, no idioms. At most ${EXPERT_QUESTION_MAX_WORDS} words.`,
          "Open with the question itself, asked so it can be answered with yes or no, a number, a name or a date whenever the need allows. Ask at most one open question after it.",
          "Then say in one sentence why the buyer needs it, in the buyer's terms.",
          `Keep the subject to ${EXPERT_SUBJECT_MAX_WORDS} words or fewer, naming the topic (\"Call recording retention\"), not the process.`,
          "Name the requirement by requirement_label when one is given; never quote an id.",
          "Suggest a due date the expert can plausibly meet, not the RFP deadline itself, in suggested_due_days only.",
        ],
        prohibited: [
          "Send anything — this drafts a body only, for human approval before dispatch",
          "State or imply an answer the expert hasn't given yet",
          "Ask for paragraphs, a write-up or a narrative",
          "Write the due date or a deadline in the body; the expert's page shows it",
          "Use the team's own words: governed, evidence, source, snapshot, citation, drafter, library entry, SME",
        ],
      }),
      user: userPrompt({ requirement_id: input.requirement_id, requirement_label: input.requirement_label ?? null, domain: input.domain, recipient_context: input.recipient_context }, [
        { source_object_type: "requirement", source_object_id: input.requirement_id, text: input.requirement_text },
        { source_object_type: "open_question", source_object_id: input.requirement_id, text: input.open_question },
        ...(input.draft_excerpt ? [{ source_object_type: "draft_excerpt", source_object_id: input.requirement_id, text: input.draft_excerpt }] : []),
      ]),
    };
  },
};
