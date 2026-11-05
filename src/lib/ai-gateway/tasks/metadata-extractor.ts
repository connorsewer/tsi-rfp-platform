import type { z } from "zod";
import { MetadataExtractionOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-003 metadata_extractor. Vault: 05_AI/prompts/P003_Metadata_Extractor.md.
 * Purpose: extract normalized RFP metadata and populate source-backed ExtractedField records.
 *
 * D-117 (version 1.1.0): the same call reads what the buyer says about the bid (CONTEXT_FIELD_NAMES),
 * for the kick-off and the plan. D-247 (1.2.0): and the buyer's contact for the proposal letter.
 * D-259 (1.3.0): and the date the buyer says it will announce the award. D-382 (1.4.0): that date as a day or a month, never a time.
 */
export interface MetadataExtractorInput {
  documents: UntrustedText[];
  field_names: readonly string[];
}

export type MetadataExtractionOutputT = z.infer<typeof MetadataExtractionOutput>;

export const metadataExtractorTask: AiTask<MetadataExtractorInput, MetadataExtractionOutputT> = {
  id: "AI-TASK-003",
  version: "1.4.0",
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
          "award_expected_datetime: when the documents say the award will be announced or bidders notified (\"Notification of award\", \"Anticipated award date\"). normalized_value is the day as YYYY-MM-DD, or YYYY-MM when they give only a month (\"December 2026\" is 2026-12); never a time, and never a day they don't give. Mark it missing when they don't say; never infer it from the other dates.",
          "incumbent: the current provider only when the documents name one. objectives: the goals the buyer states for this contract. background: what the buyer says about their current situation and why they are buying. service_volumes: the volumes the buyer gives (contacts, users, sites, hours, languages), with their units. evaluation_criteria: how responses are scored, with each weight as stated. For these five, extracted_value is the buyer's own words (at most 600 characters, cut at a sentence) and normalized_value a plain summary of at most 300 characters. Mark one missing when the documents don't say it; never infer it.",
          "buyer_contact_name, buyer_contact_title, buyer_address, buyer_city: the one person the documents name as the buyer's contact for this solicitation (the issuing officer, buyer or procurement contact), their title, the street address responses or correspondence go to, and that address's city, state and ZIP (\"Boca Raton, FL 33431\"). extracted_value and normalized_value are the document's own text. Only a contact the documents name; a generic mailbox or office alone is not a name. Mark each missing when the documents don't say it; never infer it.",
        ],
        prohibited: ["Assume a time zone", "Infer contract value or profitability without supplied data", "Write to the CRM"],
      }),
      user: userPrompt({ field_names: input.field_names }, input.documents),
    };
  },
};
