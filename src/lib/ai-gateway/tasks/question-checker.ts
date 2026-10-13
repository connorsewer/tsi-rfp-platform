import type { z } from "zod";
import { QuestionCheckOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";
import { ACKNOWLEDGEMENT_RULE } from "./requirement-classifier";

/**
 * AI-TASK-037 question_checker (parsing step 2). The second, independent read of which passages the
 * response must answer. It never sees what the first read said; where the two differ on whether a
 * passage is a question, the row waits for a person to confirm it instead of either read deciding.
 */
export interface QuestionCheckerInput {
  file: { name: string; type: string };
  passage_ids: string[];
  passages: UntrustedText;
}

export type QuestionCheckOutputT = z.infer<typeof QuestionCheckOutput>;

export const questionCheckerTask: AiTask<QuestionCheckerInput, QuestionCheckOutputT> = {
  id: "AI-TASK-037",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: QuestionCheckOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose: "Read an RFP's passages and say, for each, whether the bidder's response must answer it.",
        required: [
          'Each line is one passage: "[P12; page 4; list item; no. 1.2; bold] the passage\'s words". P12 is its id; "no." is the buyer\'s own number. Table cells are separated by " | ".',
          "Give every id in passage_ids exactly one entry, in the order given, and no other id.",
          "kind question: the response must address it. A question, a request to describe, provide, upload, explain or list something, a capability, specification or service level the bidder must meet, and a numbered questionnaire or portal row the bidder fills in, uploads to or answers Yes / No.",
          ACKNOWLEDGEMENT_RULE,
          "kind instruction: how, when, where or in what format to submit, who to contact, and a condition or term of the procurement the bidder follows but doesn't answer on its own. kind boilerplate: everything else, headings, background and disclaimers included.",
        ],
        prohibited: ["Name an id that is not in passage_ids", "Leave a passage out"],
      }),
      user: userPrompt({ file: input.file, passage_ids: input.passage_ids }, [input.passages]),
    };
  },
};
