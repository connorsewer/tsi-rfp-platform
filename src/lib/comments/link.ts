import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { answer_comments, people, response_items, sme_questions } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { resolveReviewLink, RFP_CLOSED_FOR_EXPERT, type ReviewRequestRow } from "@/lib/review/review-links";
import { firstName } from "@/lib/text/first-name";
import { labelOf, threadsByQuestion, type ThreadView } from "./comments";
import { COMMENT_MAX } from "./limits";

/**
 * D-204, PR C: comments on an expert's review link, for someone who isn't signed in. The link is
 * the credential (D-018), so everything here is scoped by it: the threads read are the open ones on
 * the one question the link is about, and a reply lands only on one of those, while the link is
 * open, recorded as the reviewer named on the link with `via = review_link`. Nothing else is read
 * or written through it: no resolve, no reopen, no new thread, and no model runs.
 */

/** The most replies one link takes, so a link that leaks can't fill a thread. */
export const LINK_REPLY_MAX = 20;

/** The question a link is about, when it is about an RFP's question: an answer's review, or an expert question on one. */
export function linkQuestion(db: Db, request: ReviewRequestRow): { rfp_id: string; requirement_id: string } | null {
  if (request.target_type === "response_item") {
    const item = db.select({ rfp_id: response_items.rfp_id, requirement_id: response_items.requirement_id }).from(response_items).where(eq(response_items.response_item_id, request.target_id)).get();
    return item ?? null;
  }
  if (request.target_type === "sme_question") {
    const q = db.select({ rfp_id: sme_questions.rfp_id, requirement_id: sme_questions.requirement_id }).from(sme_questions).where(eq(sme_questions.sme_question_id, request.target_id)).get();
    return q?.requirement_id ? { rfp_id: q.rfp_id, requirement_id: q.requirement_id } : null;
  }
  return null;
}

/** One comment as the link page draws it: no ids but the thread's, nothing a reader could act on but a reply. */
export interface LinkComment {
  author: string;
  when: string;
  body: string;
  /** Words from outside the app (a Word file, a review link), in the outside-words mark. */
  outside: boolean;
  from: "word" | "review_link" | null;
}

export interface LinkThread {
  thread_id: string;
  /** "On “…”", "Was on “…”, changed in version 4.", or null for the whole answer. */
  on: string | null;
  /** The thread asks something of the reviewer. */
  for_you: boolean;
  for_name: string | null;
  comments: LinkComment[];
}

const view = (t: ThreadView): LinkThread => ({
  thread_id: t.thread_id,
  on: t.was ?? (t.quote ? `On “${t.quote}”` : null),
  for_you: t.for_me,
  for_name: t.for_name,
  comments: t.comments.map((c) => ({ author: c.author, when: c.when, body: c.body, outside: c.outside, from: c.via === "word" || c.via === "review_link" ? c.via : null })),
});

/** The open threads on the link's question, in the order their words come. Resolved ones stay at TSI. */
export function threadsOnLink(db: Db, request: ReviewRequestRow): LinkThread[] {
  const q = linkQuestion(db, request);
  if (!q) return [];
  const threads = threadsByQuestion(db, q.rfp_id, [request.reviewer_person_id], { requirement_ids: [q.requirement_id] }).get(q.requirement_id) ?? [];
  return threads.filter((t) => !t.resolved).map(view);
}

export type LinkReply = { ok: true; message: string } | { ok: false; message: string };

/** The reviewer's reply on an open thread of their link's question, under their name from People. */
export function replyOnLink(db: Db, input: { token: string; thread_id: string; body: string; now?: Date }): LinkReply {
  const now = input.now ?? new Date();
  const link = resolveReviewLink(db, input.token, now);
  if (link.state === "unknown") return { ok: false, message: "This link does not match an open request. Ask the person who sent it." };
  if (link.state === "revoked") return { ok: false, message: "This link was withdrawn. Ask the person who sent it for a new one." };
  if (link.state === "expired") return { ok: false, message: "This link has expired. Ask the person who sent it for a new one." };
  if (link.state === "completed") return { ok: false, message: "This link closed when your review was recorded. Ask the person who sent it for a new one." };
  if (link.state === "closed") return { ok: false, message: RFP_CLOSED_FOR_EXPERT };
  const request = link.request;
  const q = linkQuestion(db, request);
  if (!q) return { ok: false, message: "There are no comments on this link." };
  const body = input.body.trim();
  if (!body) return { ok: false, message: "Write the reply first." };
  if (body.length > COMMENT_MAX) return { ok: false, message: `Keep a reply under ${COMMENT_MAX.toLocaleString("en-US")} characters.` };

  const root = db
    .select()
    .from(answer_comments)
    .where(
      and(
        eq(answer_comments.comment_id, input.thread_id),
        eq(answer_comments.thread_id, input.thread_id),
        eq(answer_comments.rfp_id, q.rfp_id),
        eq(answer_comments.requirement_id, q.requirement_id),
        isNull(answer_comments.withdrawn_at),
      ),
    )
    .get();
  if (!root) return { ok: false, message: "That comment is not on this link." };
  if (root.state !== "open") return { ok: false, message: "Someone at TSI resolved that comment, so it is closed." };

  const reviewer = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, request.reviewer_person_id)).get();
  if (!reviewer) return { ok: false, message: "This link does not match an open request. Ask the person who sent it." };
  const sent = db
    .select({ n: sql<number>`count(*)` })
    .from(answer_comments)
    .where(
      and(
        eq(answer_comments.via, "review_link"),
        eq(answer_comments.author_id, reviewer.id),
        eq(answer_comments.requirement_id, q.requirement_id),
        sql`${answer_comments.created_at} >= ${request.created_at}`,
      ),
    )
    .get()?.n ?? 0;
  if (sent >= LINK_REPLY_MAX) return { ok: false, message: "That is as many replies as one link takes. Ask the person who sent it to carry on with you." };

  const label = labelOf(db, q.rfp_id, q.requirement_id);
  const comment_id = crypto.randomUUID();
  db.transaction((tx) => {
    const t = txDb(tx);
    // The thread's state is read again inside the write, so a resolve that lands first wins.
    const open = t.select({ state: answer_comments.state }).from(answer_comments).where(eq(answer_comments.comment_id, root.comment_id)).get();
    if (open?.state !== "open") return;
    const next = (t.select({ n: sql<number>`max(${answer_comments.ordinal})` }).from(answer_comments).where(eq(answer_comments.thread_id, root.thread_id)).get()?.n ?? 0) + 1;
    t.insert(answer_comments)
      .values({
        comment_id,
        rfp_id: root.rfp_id,
        requirement_id: root.requirement_id,
        thread_id: root.thread_id,
        ordinal: next,
        body,
        author_id: reviewer.id,
        author_name: reviewer.name,
        via: "review_link",
        created_at: now.toISOString(),
      })
      .run();
    recordEvent(t, {
      correlation_id: request.review_id,
      rfp_id: root.rfp_id,
      event_type: "comment.replied",
      actor_type: "user",
      actor_id: reviewer.id,
      related_object_type: "answer_comment",
      related_object_id: comment_id,
      // Never the token: the event log is readable by anyone who can see the RFP.
      metadata: { requirement_id: root.requirement_id, label, thread_id: root.thread_id, chars: body.length, review_id: request.review_id, via: "review_link" },
    });
  });
  const landed = db.select({ id: answer_comments.comment_id }).from(answer_comments).where(eq(answer_comments.comment_id, comment_id)).get();
  if (!landed) return { ok: false, message: "Someone at TSI resolved that comment, so it is closed." };
  return { ok: true, message: `Thanks, ${firstName(reviewer.name)}. Your reply is on the comment.` };
}
