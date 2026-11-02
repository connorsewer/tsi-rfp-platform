import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { answer_comments, people, requirements, response_items } from "@/lib/domain/schema";
import { addComment, COMMENT_MAX, editComment, labelOf, QUOTE_MAX, reopenThread, replyToThread, resolveThread, withdrawComment, type Said } from "./comments";

/**
 * D-204: the comment acts, defined once. The Document's margin and Answers serve them through
 * `serverAction` in `app/rfps/[rfp_id]/drafting/comment-actions.ts`. D-211 (Connor, 14 Oct): Ask does
 * with comments what the person can, as the person and under their role, so each is a do act Undo this
 * turn reverses (`./comment-undo`): Ask runs it, the row says `via = ask`, and in a conversation that
 * read outside words it goes on a card the person presses. A comment is still only its author's to
 * change or withdraw, whoever asks.
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");
const thread_id = z.string().min(1).describe("The thread's id: its first comment's.");
const comment_id = z.string().min(1).describe("The comment's id.");
const body = z.string().max(COMMENT_MAX).describe("The comment, in the person's words, or as they asked for it to be put.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// The Document's margin first, where Ask's change lands; the RFP's layout covers Answers, Today's count and Activity.
const pages = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/drafting/document`, `/rfps/${i.rfp_id}`];

type Comment = typeof answer_comments.$inferSelect;
const MISSING = () => refuse("invalid_input", "That comment is not here any more. Read the answer again for its threads.");

const commentOn = (db: Db, rfp_id: string, id: string): Comment | undefined =>
  db.select().from(answer_comments).where(and(eq(answer_comments.rfp_id, rfp_id), eq(answer_comments.comment_id, id))).get();

/** A thread's root, as a card reads it: refused once it is gone or withdrawn. */
const rootOn = (db: Db, rfp_id: string, id: string): Comment | ActionRefusal => {
  const root = commentOn(db, rfp_id, id);
  return root && root.thread_id === root.comment_id && !root.withdrawn_at ? root : MISSING();
};

/** What a card on a thread read: its state and how many comments it holds, so a press after anyone wrote on it refuses. */
function threadVersion(db: Db, root: Comment): string {
  const rows = db.select({ id: answer_comments.comment_id, body: answer_comments.body, withdrawn: answer_comments.withdrawn_at }).from(answer_comments).where(eq(answer_comments.thread_id, root.thread_id)).all();
  return digest(root.state, rows);
}

const onThread = (db: Db, root: Comment, says: string, shows?: unknown): ActionPreview => ({
  says,
  shows,
  versions: { [`answer_comments:${root.thread_id}`]: threadVersion(db, root) },
});

const quoteOf = (q: string | null | undefined) => (q ? q.replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX) : "");

export const COMMENT_ACTIONS = {
  comment_add: defineAction({
    name: "comment_add",
    title: "Comment on an answer",
    describe: "Starts a comment thread on an answer, on the words quoted from one version or on the whole answer, for a person on People to answer when one is named.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id."),
      response_item_id: z.string().nullish().describe("The answer version the words were selected in; null for a comment on the whole answer."),
      quote: z.string().max(QUOTE_MAX * 2).nullish().describe("The selected words; null for the whole answer."),
      body,
      for_person_id: z.string().nullish().describe("Who the comment asks something of, a person on People by their person id; null for no one."),
    }),
    editable: ["body"],
    preview: (i, { db }) => {
      const q = db.select({ id: requirements.requirement_id }).from(requirements).where(and(eq(requirements.rfp_id, i.rfp_id), eq(requirements.requirement_id, i.requirement_id))).get();
      if (!q) return refuse("invalid_input", "That question is not on this RFP any more. Read Answers again for its id.");
      const forName = i.for_person_id ? db.select({ name: people.name }).from(people).where(eq(people.person_id, i.for_person_id)).get()?.name : null;
      if (i.for_person_id && !forName) return refuse("invalid_input", "That person is not on People. Read People for their id.");
      const item = i.response_item_id ? db.select({ version: response_items.version }).from(response_items).where(eq(response_items.response_item_id, i.response_item_id)).get() : null;
      const label = labelOf(db, i.rfp_id, i.requirement_id);
      const quote = quoteOf(i.quote);
      return {
        says: `Comment on ${label}${forName ? ` for ${forName}` : ""}: “${i.body.trim()}”`,
        shows: { on: quote || "the whole answer", for: forName ?? null, body: i.body.trim() },
        versions: { [`requirements:${i.requirement_id}`]: digest(i.response_item_id ?? null, item?.version ?? null) },
      };
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => addComment(db, principal, i),
  }),

  comment_reply: defineAction({
    name: "comment_reply",
    title: "Reply to a comment",
    describe: "Adds a reply at the end of an answer's comment thread, which opens the thread again when it was resolved.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, thread_id, body }),
    editable: ["body"],
    preview: (i, { db }) => {
      const root = rootOn(db, i.rfp_id, i.thread_id);
      if ("ok" in root) return root;
      const label = labelOf(db, i.rfp_id, root.requirement_id);
      return onThread(db, root, `Reply on ${label}${root.state === "resolved" ? ", opening the thread again" : ""}: “${i.body.trim()}”`, { body: i.body.trim() });
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => replyToThread(db, principal, i),
  }),

  comment_edit: defineAction({
    name: "comment_edit",
    title: "Change your comment's words",
    describe: "Rewrites the words of a comment the person wrote themselves, keeping the earlier words in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, comment_id, body }),
    editable: ["body"],
    preview: (i, { db }) => {
      const row = commentOn(db, i.rfp_id, i.comment_id);
      if (!row || row.withdrawn_at) return MISSING();
      return {
        says: `Change the comment's words on ${labelOf(db, i.rfp_id, row.requirement_id)} to “${i.body.trim()}”`,
        shows: { before: row.body, after: i.body.trim() },
        versions: { [`answer_comments:${row.comment_id}`]: digest(row.body, row.history.length) },
      };
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => editComment(db, principal, i),
  }),

  comment_resolve: defineAction({
    name: "comment_resolve",
    title: "Resolve a comment thread",
    describe: "Resolves an open comment thread on an answer, saying it is resolved and nothing about the answer's words.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, thread_id }),
    preview: (i, { db }) => {
      const root = rootOn(db, i.rfp_id, i.thread_id);
      return "ok" in root ? root : onThread(db, root, `Resolve the comment on ${labelOf(db, i.rfp_id, root.requirement_id)}`);
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => resolveThread(db, principal, i),
  }),

  comment_reopen: defineAction({
    name: "comment_reopen",
    title: "Reopen a comment thread",
    describe: "Opens a resolved comment thread on an answer again.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, thread_id }),
    preview: (i, { db }) => {
      const root = rootOn(db, i.rfp_id, i.thread_id);
      return "ok" in root ? root : onThread(db, root, `Open the comment on ${labelOf(db, i.rfp_id, root.requirement_id)} again`);
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => reopenThread(db, principal, i),
  }),

  comment_withdraw: defineAction({
    name: "comment_withdraw",
    title: "Withdraw your comment",
    describe: "Withdraws a comment the person wrote themselves while nobody has replied to it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, comment_id }),
    preview: (i, { db }) => {
      const row = commentOn(db, i.rfp_id, i.comment_id);
      if (!row || row.withdrawn_at) return MISSING();
      const root = rootOn(db, i.rfp_id, row.thread_id);
      return "ok" in root ? root : onThread(db, root, `Withdraw the comment on ${labelOf(db, i.rfp_id, row.requirement_id)}: “${row.body}”`);
    },
    rfp: onRfp,
    refresh: pages,
    run: (i, { db, principal }): Said => withdrawComment(db, principal, i),
  }),
};
