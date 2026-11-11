import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { FEEDBACK_KIND } from "@/lib/domain/enums";
import { cleanPath, FEEDBACK_MAX, feedbackRefused, KIND_WORDS, sendFeedback } from "./notes";

/**
 * D-239. Sending feedback from Ask: the person says something is broken or could be better, and Ask
 * puts their words on a card they press, as the page's Send feedback box would send them. The words
 * are the person's own, from their message; Ask never writes feedback of its own.
 */
type Said = { ok: boolean; message: string; note_id?: string };

export const FEEDBACK_ACTIONS = {
  feedback_send: defineAction({
    name: "feedback_send",
    title: "Send feedback",
    describe: "Sends the team the person's own note about Signet itself, something broken or something they would like, with the page they were on.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { outside: "The note reaches the team as soon as it is sent." },
    lasting: "The note goes to the team, who answer it on My feedback.",
    input: z.object({
      kind: z.enum(FEEDBACK_KIND).describe("bug: something in Signet is broken or wrong. idea: something the person would like it to do."),
      body: z
        .string()
        .max(FEEDBACK_MAX * 2)
        .describe(`What the person said, in their own words from their message, up to ${FEEDBACK_MAX} characters. Add nothing of your own.`),
      path: z.string().max(500).nullish().describe("The path of the page the person is on, from this conversation's page (\"/rfps/…/requirements\"); null when the conversation has no page."),
    }),
    editable: ["kind", "body"],
    refresh: () => ["/feedback"],
    preview: (i, { db, principal }): ActionPreview | ActionRefusal => {
      const refused = feedbackRefused(db, principal.actor_id, i.body);
      if (refused) return refused;
      const body = i.body.trim();
      return {
        says: `Send feedback, ${KIND_WORDS[i.kind].toLowerCase()}: “${body.length > 200 ? `${body.slice(0, 199).trimEnd()}…` : body}”`,
        shows: { kind: i.kind, body, path: cleanPath(i.path) },
        versions: { [`feedback_notes:${principal.actor_id}`]: digest({ kind: i.kind, body }) },
      };
    },
    run: async (i, { db, principal }): Promise<Said | ActionRefusal> => {
      const sent = await sendFeedback(db, principal, { kind: i.kind, body: i.body, path: i.path ?? null }, principal.via);
      return sent.ok ? { ok: true, message: "Sent. The team answers on My feedback, and Today shows you when they do.", note_id: sent.note_id } : sent;
    },
  }),
};
