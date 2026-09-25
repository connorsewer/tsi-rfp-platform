import type { z } from "zod";
import { ResponseDraftOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-009 content_retrieval_and_response_draft. Vault: 05_AI/prompts/P009_Response_Drafting.md.
 * Purpose: draft one response item from governed sources. `retrieved_sources` is the frozen retrieval-snapshot set (plan §5b rule 2) —
 * still wrapped untrusted; a stale or superseded source is a real risk (05_AI/04, spike 5b).
 */
export interface ContentRetrievalAndResponseDraftInput {
  requirement_id: string;
  /** Solicitation text. Untrusted: it goes in a fenced segment, never the JSON half. */
  requirement_text: string;
  parent_context: string | null;
  retrieved_sources: UntrustedText[];
  format_constraints: string | null;
  /**
   * D-077. Each source's standing, an app record (JSON half): whether a person approved it, and
   * whether it was written as an answer to this very requirement. Audit L-05: the conditions a
   * person approved it under, and whether it was written for one client.
   */
  source_standing?: Array<{
    id: string;
    standing: "approved" | "approved_with_conditions" | "unreviewed";
    written_for_this_requirement?: true;
    conditions?: string;
    written_for_one_client?: true;
  }>;
}

export type ResponseDraftOutputT = z.infer<typeof ResponseDraftOutput>;

export const contentRetrievalAndResponseDraftTask: AiTask<ContentRetrievalAndResponseDraftInput, ResponseDraftOutputT> = {
  id: "AI-TASK-009",
  version: "1.1.0",
  tier: "reasoning",
  temperature: 0.2,
  outputSchema: ResponseDraftOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Draft one response item that answers the requirement below from the retrieved sources.",
        required: [
          "Answer every part of the requirement.",
          "Use the client's terminology without changing what TSI actually commits to.",
          "Keep source-backed facts distinct from persuasive framing; cite every material statement with source ids from the retrieved set only, in square brackets right after it: [id] or [id; id], never in parentheses.",
          "Where sources cover the same point, build the answer on and cite the one source_standing marks written_for_this_requirement first, then approved sources, then approved_with_conditions; cite an unreviewed source only for what no approved source covers.",
          "A source with conditions in source_standing may support a statement only where those conditions hold for this requirement; where they don't hold, or you can't tell, don't rely on it.",
          "A source marked written_for_one_client was written for another client: take only what holds for TSI in general, never that client's name, figures or terms.",
        ],
        prohibited: ["Invent capabilities, certifications, staffing, implementation detail, pricing, or legal commitments", "Use stale or superseded content as the sole support for a claim"],
      }),
      user: userPrompt({ requirement_id: input.requirement_id, format_constraints: input.format_constraints, ...(input.source_standing ? { source_standing: input.source_standing } : {}) }, [
        { source_object_type: "requirement", source_object_id: input.requirement_id, text: input.requirement_text },
        ...(input.parent_context ? [{ source_object_type: "parent_requirement", source_object_id: input.requirement_id, text: input.parent_context }] : []),
        ...input.retrieved_sources,
      ]),
    };
  },
};
