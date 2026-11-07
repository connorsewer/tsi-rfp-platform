import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { draftResponse } from "@/lib/draft/draft";
import { NOTE_CHARS } from "@/lib/draft/revise";
import { reviseAnswer } from "./answer-revise";
import { bestGuessFor } from "./best-guess-act";

/**
 * The acts that propose new words for an answer, defined once. Ask calls them;
 * the page's Revise with a note writes a version instead (D-115), so no button serves these yet. The
 * proposal is decided where every proposal is: in the conversation, or on Draft › Changes.
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");

export const ANSWER_ACTIONS = {
  answer_revise: defineAction({
    name: "answer_revise",
    title: "Propose new words for an answer",
    describe: "Proposes new words for one drafted answer, rewritten to a note from the answer's own sources, citations kept where they hold.",
    class: "show",
    proposes: true,
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id, from the RFP's requirements or Document page."),
      note: z.string().trim().min(1).max(NOTE_CHARS).describe("What to change, in the person's words: shorter, lead with the 24/7 desk, answer the second part."),
    }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    // The gateway is the app's unless an eval run stores or replays the drafter's call; it is loaded only when the act runs.
    run: async (i, { db, principal, gateway }) => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return reviseAnswer(db, principal, i, (d, input) => draftResponse(d, g, input));
    },
  }),

  /**
   * D-423: a best guess for the parts the library does not cover. Every TSI fact is a blank that asks an expert one short
   * question; the guess waits as a proposed change, and only a person keeps it, on the answer's own page (Keep is a person's
   * word mark, so Ask never presses it, D-269). Ask offers it; it never keeps it, fills a blank or removes it.
   */
  answer_best_guess: defineAction({
    name: "answer_best_guess",
    title: "Write a best guess",
    describe: "Proposes a best guess for the parts of one question the library does not cover, with a blank for an expert in place of every TSI fact.",
    class: "show",
    proposes: true,
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id, from the RFP's Draft page (sections[].questions[].requirement_id)."),
    }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal, gateway }) => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return bestGuessFor(db, principal, i, g);
    },
  }),
};
