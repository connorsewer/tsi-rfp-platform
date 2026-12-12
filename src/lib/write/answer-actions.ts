import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { refuse } from "@/lib/actions/refusal";
import { movedOnRewrite, noRedo } from "@/lib/changes/proposed";
import { proposed_changes, retrieval_snapshots } from "@/lib/domain/schema";
import { ADDED_ENTRIES_MAX, addedEntries, addedEntryIds, addedWordIds } from "@/lib/draft/added-entries";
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
    describe: "Proposes new words for one drafted answer, rewritten to a note from the answer's own sources and any library entries named, citations kept where they hold.",
    class: "show",
    proposes: true,
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id, from the RFP's requirements or Document page."),
      note: z.string().trim().min(1).max(NOTE_CHARS).describe("What to change, in the person's words: shorter, lead with the 24/7 desk, answer the second part."),
      entry_ids: z
        .array(z.string().min(1))
        .max(ADDED_ENTRIES_MAX)
        .nullable()
        .optional()
        .describe("Library entries to draw on beside the answer's own sources, by id from library_search or /content/<id>, when the person asks to use them; null when they named none."),
    }),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    // The gateway is the app's unless an eval run stores or replays the drafter's call; it is loaded only when the act runs.
    run: async (i, { db, principal, gateway }) => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return reviseAnswer(db, principal, { ...i, entry_ids: i.entry_ids ?? undefined }, (d, input) => draftResponse(d, g, input));
    },
  }),

  /**
   * D-422. A rewrite drawn from an older version is never accepted on top of newer edits: it is redone on the
   * latest words, with the note it was asked with, as a new proposal a person still accepts. The old one is
   * rejected as redone. A rewrite from a conversation that read outside text stays marked.
   */
  answer_redo: defineAction({
    name: "answer_redo",
    title: "Redo on the latest words",
    describe: "Redoes a proposed rewrite whose answer changed since, on the answer's latest words and with the same note.",
    class: "show",
    proposes: true,
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      change_id: z.string().min(1).describe("The waiting rewrite's id, from the conversation or Draft › Changes."),
    }),
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal, gateway }) => {
      const change = db
        .select()
        .from(proposed_changes)
        .where(and(eq(proposed_changes.proposed_change_id, i.change_id), eq(proposed_changes.rfp_id, i.rfp_id), eq(proposed_changes.decision, "pending"), isNull(proposed_changes.action)))
        .get();
      if (!change || change.target_type !== "response_item") return refuse("invalid_input", "That rewrite is not waiting on this RFP.");
      if (movedOnRewrite(db, change) === null) return refuse("invalid_input", "The answer has not changed since this rewrite. Accept or reject it.");
      // Only a chat rewrite's reason is the person's own ask (Code review): never pass the app's or a model's words as theirs.
      const cannot = noRedo(change.source);
      if (cannot) return refuse("invalid_input", cannot);
      if (!change.reason?.trim()) return refuse("invalid_input", "This rewrite has no note to redo it with. Revise the answer with a new note.");
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      const marked = principal.marked || !!(change.provenance as { marked?: boolean } | null)?.marked;
      // D-589: the entries the rewrite was drawn with are drawn on again. D-591: so are the writer's words it was drawn with, and no new ones are taken.
      const snapshot_id = (change.provenance as { retrieval_snapshot_id?: string } | null)?.retrieval_snapshot_id;
      const snapshot = snapshot_id ? db.select({ filters: retrieval_snapshots.filters }).from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, snapshot_id)).get() : undefined;
      // One that can no longer be used is left out, as a plain redo leaves out a retired source: a redo never refuses for it.
      const entry_ids = addedEntryIds(snapshot).filter((id) => addedEntries(db, i.rfp_id, [id]).ok);
      return reviseAnswer(db, { ...principal, ...(marked ? { marked: true as const } : {}) }, { rfp_id: i.rfp_id, requirement_id: change.target_id, note: change.reason, ...(entry_ids.length ? { entry_ids } : {}), carried_words: addedWordIds(snapshot) }, (d, input) => draftResponse(d, g, input));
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
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal, gateway }) => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return bestGuessFor(db, principal, i, g);
    },
  }),
};
