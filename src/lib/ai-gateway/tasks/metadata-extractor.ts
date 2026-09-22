import type { z } from "zod";
import { MetadataExtractionOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-003 metadata_extractor. Vault: 05_AI/prompts/P003_Metadata_Extractor.md.
 * Purpose: extract normalized RFP metadata and populate source-backed ExtractedField records.
 */
export interface MetadataExtractorInput {
  documents: UntrustedText[];
  field_names: readonly string[];
}

export type MetadataExtractionOutputT = z.infer<typeof MetadataExtractionOutput>;

export const metadataExtractorTask: AiTask<MetadataExtractorInput, MetadataExtractionOutputT> = {
  id: "AI-TASK-003",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: MetadataExtractionOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Extract normalized RFP metadata and populate source-backed extracted-field records.",
        required: [
          "Keep the original and normalized value for every field.",
          "Capture the time zone or mark it missing; never assume one.",
          "Report all conflicting due dates and explain precedence (latest addendum wins).",
        ],
        prohibited: ["Assume a time zone", "Infer contract value or profitability without supplied data", "Write to Zoho"],
      }),
      user: userPrompt({ field_names: input.field_names }, input.documents),
    };
  },
};
