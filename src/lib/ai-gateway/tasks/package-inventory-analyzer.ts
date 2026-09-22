import type { z } from "zod";
import { PackageInventoryOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-002 package_inventory_analyzer. Vault: 05_AI/prompts/P002_Package_Inventory.md.
 * Purpose: inventory supplied artifacts, identify versions/addenda, and prepare a
 * portal-attestation checklist.
 */
export interface PackageInventoryInput {
  files: Array<{ original_filename: string; size_bytes?: number | null; page_count?: number | null; content: UntrustedText }>;
  portal_captures: UntrustedText[];
}

export type PackageInventoryOutputT = z.infer<typeof PackageInventoryOutput>;

export const packageInventoryAnalyzerTask: AiTask<PackageInventoryInput, PackageInventoryOutputT> = {
  id: "AI-TASK-002",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: PackageInventoryOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose:
          "Inventory the supplied package artifacts, identify versions and addenda, and prepare a portal-attestation checklist. " +
          "document_type is one of: solicitation, questionnaire, pricing_form, submission_form, addendum, terms, attachment, reference. " +
          "Each file's excerpt is the first part of its extracted text.",
        required: [
          "Preserve original filenames exactly.",
          "Separate current, superseded, addendum, reference, and unknown items.",
          "State that package completeness is not proven from downloads alone, without portal attestation.",
        ],
        prohibited: ["Rename originals", "Claim portal completeness from downloads alone", "Discard older versions"],
      }),
      user: userPrompt(
        { files: input.files.map((f) => ({ original_filename: f.original_filename, size_bytes: f.size_bytes ?? null, page_count: f.page_count ?? null })) },
        [...input.files.map((f) => f.content), ...input.portal_captures],
      ),
    };
  },
};
