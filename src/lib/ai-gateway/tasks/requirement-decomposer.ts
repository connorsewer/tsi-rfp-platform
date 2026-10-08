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
  version: "1.4.0",
  tier: "fast",
  temperature: 0,
  outputSchema: RequirementDecompositionOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Create a complete atomic requirement inventory: portal fields, attachments, physical delivery, limits, and evaluation criteria.",
        required: [
          "requirement_text is the source's own words, copied exactly: no rewording, shortening, merging or splitting of a sentence. The proposal team answers the RFP's wording, so a reworded requirement is wrong. normalized_requirement may restate it plainly.",
          "Each list item (a line starting with a number, a letter or \"-\") is its own requirement, one per line, never two items joined or one item broken up. When an item has sub-items, emit it too and set each sub-item's parent_temp_id to it; a heading or lead-in sentence over a list (\"Areas to Cover in Your Proposal\", \"We are specifically looking for the following items:\") is the parent of the items under it. A list item's number (e.g. \"7\") is its source_label, without the number in requirement_text.",
          "A question written as two or more sentences that ask about one thing is one requirement, all its sentences together (\"Describe your dispute process. Include timelines.\"). Split a question only where the source numbers or letters its parts, and keep each part's parent.",
          "Capture response type, mandatory level, limits, and evaluation weight.",
          "Create traceability back to the exact source for every requirement: cite the chunk locator shown in brackets before the text (e.g. [page 7], [Privacy & Security row 4]).",
          "A questionnaire row with its own identifier (e.g. 4.01, M-3) is one requirement of kind question, even when it is phrased as a statement to confirm; keep its identifier as source_label and its wording as requirement_text.",
          "kind question: anything the response must address. That is a question, a request to describe, provide, explain, identify or list something, a capability, specification or service level the bidder's solution or service must meet (the response says whether and how it meets it), an experience the buyer expects, and each topic the RFP asks proposals to cover. Most RFPs that list capabilities instead of asking questions are mostly questions.",
          "kind instruction: how, when, where or in what format to submit, page or file limits, and who to contact. kind boilerplate: background, the buyer's rights and disclaimers, the lead-in text under a heading that explains what follows, and anything else that asks nothing of the response.",
          "kind heading: each section title in the body of the RFP (\"Scope of Engagement\", \"Partner Expectations\", \"Data Protection\"), copied exactly, in the order it appears, even when it is two or three words. heading_level is 1 for a top-level section, 2 for a section under it, 3 for one under that, 4 for one under that; read the level from the numbering (\"3\" is 1, \"3.2\" is 2, \"3.2.1\" is 3, \"3.2.1.1\" is 4), the type size or the bold, or the order of the outline. A heading that is also a numbered list item with sub-items is a heading. heading_level is null for every other kind.",
          "Skip page headers, footers, page numbers, confidentiality banners, the document's title, a table of contents, sheet title rows, column labels and blank cells: they are not requirements or headings. Text that gives context but asks nothing gets kind boilerplate.",
          "required_artifacts lists the documents a bidder hands over as a file: a form to fill in or sign, a pricing page, a certificate, a license, a resume. Name each once, by the name the RFP gives it. An obligation, a performance standard or a promise is a requirement, not an artifact.",
          "category is one of: security, privacy, compliance, legal, contractual, pricing, experience, references, implementation, reporting, operations, staffing, insurance, certification, licensing, geography, submission_condition, instructions, other.",
        ],
        prohibited: ["Treat examples as mandatory unless the source says so", "Invent evaluation weights", "Hide unparsed sections", "Emit a page header, page footer or the document title as a requirement or a heading"],
      }),
      user: userPrompt({ package_attested_complete: input.package_attested_complete }, input.documents),
    };
  },
};
