import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { addComment, COMMENT_MAX, editComment, QUOTE_MAX, reopenThread, replyToThread, resolveThread, withdrawComment, type Said } from "./comments";

/**
 * D-204: the comment acts, defined once. The Document's margin and Answers serve them through
 * `serverAction` in `app/rfps/[rfp_id]/drafting/comment-actions.ts`. Each is a person's own words or
 * a person's call on a thread, so each is a line act: Ask names where it is done and never takes
 * it. Resolving, reopening and withdrawing stay a person's for good; Ask's comment card comes later.
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");
const thread_id = z.string().min(1).describe("The thread's id: its first comment's.");
const comment_id = z.string().min(1).describe("The comment's id.");
const body = z.string().max(COMMENT_MAX).describe("The comment, in the person's words.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// The Document, Answers and Activity read the threads.
const pages = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`];

export const COMMENT_ACTIONS = {
  comment_add: defineAction({
    name: "comment_add",
    title: "Comment on an answer",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id."),
      response_item_id: z.string().nullish().describe("The answer version the words were selected in; null for a comment on the whole answer."),
      quote: z.string().max(QUOTE_MAX * 2).nullish().describe("The selected words; null for the whole answer."),
      body,
      for_person_id: z.string().nullish().describe("Who the comment asks something of, a person on People; null for no one."),
    }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => addComment(db, principal, i),
  }),

  comment_reply: defineAction({
    name: "comment_reply",
    title: "Reply to a comment",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, thread_id, body }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => replyToThread(db, principal, i),
  }),

  comment_edit: defineAction({
    name: "comment_edit",
    title: "Change your comment's words",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, comment_id, body }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => editComment(db, principal, i),
  }),

  comment_resolve: defineAction({
    name: "comment_resolve",
    title: "Resolve a comment thread",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, thread_id }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => resolveThread(db, principal, i),
  }),

  comment_reopen: defineAction({
    name: "comment_reopen",
    title: "Reopen a comment thread",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, thread_id }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => reopenThread(db, principal, i),
  }),

  comment_withdraw: defineAction({
    name: "comment_withdraw",
    title: "Withdraw your comment",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, comment_id }),
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => withdrawComment(db, principal, i),
  }),
};
