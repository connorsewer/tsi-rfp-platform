import type { z } from "zod";
import { ProposalAsksOutput } from "../task-schemas";
import type { AiTask, UntrustedText } from "../contracts";
import { systemPrompt, userPrompt } from "./shared";

/**
 * AI-TASK-041 proposal_asks_reader (D-269). Fast tier. The RFP's words about the cover letter and the
 * executive summary, split into short asks a writer can tick off beside the boxes on Draft › Proposal,
 * each with the RFP's own words that ask it. The words stay the RFP's: the app keeps an ask only when
 * its quote is copied exactly from a passage, and a person can edit the list.
 */
export interface ProposalAsksReaderInput {
  /** The bidder, so "the Respondent" and "the company" read as who they are. */
  bidder: string;
  /** The RFP's passages about the letter or the summary; source_object_id is the passage's id. */
  passages: UntrustedText[];
}

export type ProposalAsksOutputT = z.infer<typeof ProposalAsksOutput>;

export const proposalAsksReaderTask: AiTask<ProposalAsksReaderInput, ProposalAsksOutputT> = {
  id: "AI-TASK-041",
  version: "1.0.0",
  tier: "fast",
  temperature: 0,
  outputSchema: ProposalAsksOutput,
  tools: [],
  buildPrompt(input) {
    return {
      system: systemPrompt({
        purpose:
          "Read the RFP's instructions for the bidder's cover letter and executive summary, and list what each must say, as short asks a writer checks the letter and summary against.",
        required: [
          "One ask per thing the RFP asks the letter or summary to contain, in the order the RFP gives them. part is letter for the cover (transmittal) letter, summary for the executive summary, overview or introduction section.",
          "kind: content when it is something the words must say or describe (the categories bid on, the company's background, its approach); commitment when the bidder agrees, accepts, certifies or attests to something (accepting the terms, listing exceptions); style when it is about how the part reads or its length (plain language, non-technical readers, a page limit).",
          "words: the ask in at most twelve plain words, in sentence case, without a full stop: \"The company's background and nature of business\". Say the bidder or TSI, never \"the Respondent\".",
          "quote: the shortest run of the RFP's words that asks it, copied character for character from one passage, and source: that passage's source_object_id.",
          "Leave out who signs the letter, how it is delivered and anything not about what the letter or summary says.",
          "When the passages ask nothing of the letter or summary, return an empty asks list.",
        ],
        prohibited: ["Add an ask the passages don't make", "Merge two parts of the proposal into one ask", "Change the RFP's words inside quote"],
      }),
      user: userPrompt({ bidder: input.bidder }, input.passages),
    };
  },
};
