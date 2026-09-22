import type { z } from "zod";
import { ResponseDraftOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-009 content_retrieval_and_response_draft. Vault: 05_AI/prompts/P009_Response_Drafting.md.
 * Purpose: draft one response item from governed sources and the approved opportunity
 * strategy. `retrieved_sources` is the frozen retrieval-snapshot set (plan §5b rule 2) —
 * still wrapped untrusted; a stale or superseded source is a real risk (05_AI/04, spike 5b).
 */
export interface ContentRetrievalAndResponseDraftInput {
  requirement_text: string;
  parent_context: string | null;
  approved_strategy: string | null;
  retrieved_sources: UntrustedText[];
  format_constraints: string | null;
}

export type ResponseDraftOutputT = z.infer<typeof ResponseDraftOutput>;

export const contentRetrievalAndResponseDraftTask: AiTask<ContentRetrievalAndResponseDraftInput, ResponseDraftOutputT> = {
  id: "AI-TASK-009",
  version: "1.0.0",
  tier: "reasoning",
  temperature: 0.2,
  outputSchema: ResponseDraftOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Draft one response item from the retrieved sources and the approved opportunity strategy below.",
        required: [
          "Answer every part of the requirement.",
          "Use the client's terminology without changing what TSI actually commits to.",
          "Keep source-backed facts distinct from persuasive framing; cite every material statement with source ids from the retrieved set only.",
        ],
        prohibited: ["Invent capabilities, certifications, staffing, implementation detail, pricing, or legal commitments", "Use stale or superseded content as the sole support for a claim"],
      }),
      user: userPrompt(
        {
          requirement_text: input.requirement_text,
          parent_context: input.parent_context,
          approved_strategy: input.approved_strategy,
          format_constraints: input.format_constraints,
        },
        input.retrieved_sources,
      ),
    };
  },
};
