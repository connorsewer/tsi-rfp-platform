import type { z } from "zod";
import { RequirementClassificationOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-036 requirement_classifier (parsing step 2, plan "Requirement parsing: why it drifts").
 * The app has cut the file into passages; this read says what each passage is, by id. It writes no
 * requirement text: the words on the list are copied from the passage, so they are the RFP's own.
 */

/**
 * The tier the solicitation is read on. The reasoning tier is approved for this read;
 * change it here and nowhere else.
 */
export const REQUIREMENT_READ_TIER = "reasoning" as const;

export interface RequirementClassifierInput {
  file: { name: string; type: string };
  /** Every passage id this part holds. Each gets exactly one answer. */
  passage_ids: string[];
  /** The passages, one per line, after the headings already in force above them. */
  passages: UntrustedText;
}

export type RequirementClassificationOutputT = z.infer<typeof RequirementClassificationOutput>;

/**
 * A block of numbered conditions followed by one Yes/No row
 * that acknowledges them. The conditions are instructions; the Yes/No row is the one question.
 * A condition that asks for a disclosure or a submission in the proposal is a question (Nikki's call, D-203).
 */
export const ACKNOWLEDGEMENT_RULE =
  'Acknowledgement blocks: when numbered conditions, terms or rules are followed by one row that asks the bidder to acknowledge or accept them (often with Yes / No, "[Required]", "[Single Choice]"; e.g. "1.1.1 Vendor Acknowledges ITN Conditions"), each condition is kind instruction and the acknowledgement row is the one kind question, with the conditions\' heading as its parent. The same holds for contract terms, the evaluation process and payment types. One exception: a condition that asks the bidder to disclose or submit something with its proposal ("must disclose with their proposal the name of any officer…", "must submit the names…") is kind question, because the proposal has to carry it.';

export const requirementClassifierTask: AiTask<RequirementClassifierInput, RequirementClassificationOutputT> = {
  id: "AI-TASK-036",
  version: "1.0.0",
  tier: REQUIREMENT_READ_TIER,
  temperature: 0,
  outputSchema: RequirementClassificationOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Say what each passage of an RFP file is, so the proposal team gets every requirement, question, heading and instruction in the RFP's own words.",
        required: [
          'Each line of the file is one passage the app cut from it: "[P12; page 4; list item; no. 1.2; bold] the passage\'s words". P12 is its id. "no." is the number the buyer printed in front of it, "bold" says its words are bold, "bold title" quotes a bold run-in title, "Word list" gives its place in a Word list, "hidden sheet" marks a spreadsheet tab the buyer hid. Table cells are separated by " | ".',
          "Answer with ids only. Give every id in passage_ids exactly one entry, in the order given, and no other id. Never skip a passage: one that asks nothing is boilerplate, and a page header, footer, page number, confidentiality banner, document title, cover page line or table of contents line is furniture.",
          "kind question: anything the response must address. That is a question, a request to describe, provide, upload, explain, identify or list something, a capability, specification or service level the bidder's solution or service must meet (the response says whether and how it meets it), an experience the buyer expects, and each topic the RFP asks proposals to cover. A questionnaire or portal row with its own number that the bidder fills in, uploads to, or answers Yes / No is a question, however it is phrased.",
          ACKNOWLEDGEMENT_RULE,
          "kind instruction: how, when, where or in what format to submit, page or file limits, who to contact, and a condition, term or rule of the procurement the bidder must follow but doesn't answer on its own. kind boilerplate: background, the buyer's rights and disclaimers, a lead-in that explains what follows, a table's column header row, and anything else that asks nothing of the response.",
          'kind heading: a section title in the body of the RFP ("Scope of Work", "2.1 Charge Capture and Coding Support"), even when it is two or three words. heading_level is 1 for a top-level section, 2 for a section under it, 3 under that, 4 under that: read it from the number ("3" is 1, "3.2" is 2, "3.2.1" is 3), the type, or the order of the outline. A numbered item with sub-items under it is a heading. heading_level is null for every other kind.',
          "parent: the id of the heading or lead-in passage this one sits under: one in this part, or one of the headings listed as already in force above it. A list item's parent is the heading or lead-in sentence over its list; a sub-item's parent is its item. Null at the top of the file.",
          'continues: when one requirement was cut into two passages (a sentence that runs on into the next passage, a bold title on its own line before its words, a question written as two sentences about one thing), the later passage names the earlier one in continues and takes its kind. Never join two items the buyer numbered or lettered separately, and never join across a heading. Null otherwise.',
          "Capture mandatory level, response type, character or page limits, and evaluation weight from the passage itself; null where it says none.",
          "required_artifacts lists the documents a bidder hands over as a file: a form to fill in or sign, a pricing page, a certificate, a license, an insurance certificate, a resume. Name each once, by the name the RFP gives it, with the ids of the passages that ask for it.",
          "category is one of: security, privacy, compliance, legal, contractual, pricing, experience, references, implementation, reporting, operations, staffing, insurance, certification, licensing, geography, submission_condition, instructions, other.",
        ],
        prohibited: ["Name an id that is not in passage_ids or among the headings above", "Leave a passage out", "Write or rewrite a requirement's words", "Treat examples as mandatory unless the source says so", "Invent evaluation weights"],
      }),
      user: userPrompt({ file: input.file, passage_ids: input.passage_ids }, [input.passages]),
    };
  },
};
