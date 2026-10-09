import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { markReadyPreview, markSectionReady, reopenPreview, reopenSection } from "./sections";

/**
 * Writer view W1, the section hand-off, defined once (WO-ask step 0a). The Document's buttons
 * serve these through `serverAction` in `app/rfps/[rfp_id]/drafting/document/actions.ts`. Each
 * reverses the other with an appended event; the button also holds "Mark ready" for Undo (D-100).
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");
const section_id = z.string().min(1).describe("The section's id, from the RFP's Document page.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// The Document, Review's To approve and the Today queue all read a section's state.
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

export const SECTION_ACTIONS = {
  /** "Mark 3.3 ready": one section to review, on the answer versions drafted now. */
  section_mark_ready: defineAction({
    name: "section_mark_ready",
    title: "Mark a section ready for review",
    describe: "Marks a section of the Document ready for review, on the answers drafted now.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, section_id }),
    rfp: onRfp,
    refresh: rfpAndToday,
    preview: (i, { db }) => markReadyPreview(db, i),
    run: (i, { db, principal }) => markSectionReady(db, { ...i, actor_id: principal.actor_id, via: principal.via === "ask" ? "ask" : undefined }),
  }),

  /** Back to the writer, with what to change when someone else reopens it. */
  section_reopen: defineAction({
    name: "section_reopen",
    title: "Reopen a section",
    describe: "Reopens a section marked ready, sending it back to its writer with what to change.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, section_id, reason: z.string().nullish().describe("What to change, for the writer, when the section isn't the person's own; null when it is.") }),
    rfp: onRfp,
    refresh: rfpAndToday,
    preview: (i, { db }) => reopenPreview(db, { ...i, reason: i.reason ?? undefined }),
    run: (i, { db, principal }) => reopenSection(db, { ...i, reason: i.reason ?? undefined, actor_id: principal.actor_id, via: principal.via === "ask" ? "ask" : undefined }),
  }),
};
