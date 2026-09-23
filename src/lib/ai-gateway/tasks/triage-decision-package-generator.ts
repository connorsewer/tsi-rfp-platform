import type { z } from "zod";
import { TriageDecisionPackageOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-006 triage_decision_package_generator. Vault: 05_AI/prompts/P006_Triage_Decision_Package.md.
 * Purpose: synthesize a decision package that supports a human pursue/no-pursue decision.
 */
export interface TriageDecisionPackageInput {
  package_completeness_summary: string;
  extracted_fields_summary: string;
  requirements_and_gates_summary: string;
  owner_input: string | null;
  capacity_snapshot: string;
  /** Past outcomes with this issuer and line of business, from TSI's own post-mortems. Trusted. */
  track_record?: string;
  decision_model_configuration: string;
  /** Field values and requirement text from the RFP document. Fenced as untrusted; the summaries point at them by id. */
  client_text: UntrustedText[];
}

export type TriageDecisionPackageOutputT = z.infer<typeof TriageDecisionPackageOutput>;

export const triageDecisionPackageGeneratorTask: AiTask<TriageDecisionPackageInput, TriageDecisionPackageOutputT> = {
  id: "AI-TASK-006",
  version: "1.0.0",
  tier: "reasoning",
  temperature: 0.1,
  outputSchema: TriageDecisionPackageOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Synthesize a decision package that supports a human pursue/no-pursue decision. You do not make the decision.",
        required: [
          "Preserve an executive or owner-pre-decided lane while still showing the full analysis.",
          "Explain assumptions explicitly.",
          "Keep attractiveness, delivery feasibility, and risk as separate dimensions — do not collapse them into one unexplained score.",
          "The summaries are the application's own records of extraction and gate results. Synthesize from them; list what is thin or uncited under missing_information rather than declining.",
          "The track record is TSI's own record of past bids with this issuer and in this line of business. Use it as context for attractiveness and risk; a past loss is a reason to look closer, not a verdict.",
        ],
        prohibited: ["Make the final pursue/no-pursue decision", "Equate high strategic value with feasibility", "Hide dissenting evidence"],
      }),
      user: userPrompt(
        {
          package_completeness_summary: input.package_completeness_summary,
          extracted_fields_summary: input.extracted_fields_summary,
          requirements_and_gates_summary: input.requirements_and_gates_summary,
          owner_input: input.owner_input,
          capacity_snapshot: input.capacity_snapshot,
          track_record: input.track_record ?? "No past outcome is on record for this issuer or this line of business.",
          decision_model_configuration: input.decision_model_configuration,
        },
        input.client_text,
      ),
    };
  },
};
