import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { answer_comments, content_items, people, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { createReviewRequest, recordReview, revokeReviewRequest } from "@/lib/review/review-links";
import { openActs } from "@/lib/today/acts";
import { addComment, replyToThread, resolveThread, threadsByQuestion, threadsForYou, withdrawComment } from "./comments";
import { commentsFromWord, wordKey } from "./word";
import { LINK_REPLY_MAX, replyOnLink, threadsOnLink } from "./link";
import { personId, actorId } from "@/lib/people/ids";

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const ryanSignedIn: Principal = { person_id: "p-ryan", actor_id: "ryan.hale", role: "writer", via: "button", correlation_id: "c2" };
const T0 = new Date("2026-10-14T12:00:00.000Z");

let db: Db;
let rfp_id: string;
let q1: string;
let q2: string;
let answer: string;

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Retention", issuer_name: "Lakeview County", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get().rfp_id;
  q1 = db.insert(requirements).values({ rfp_id, requirement_text: "Describe data retention.", normalized_requirement: "x", category: "security", source_label: "3.3.1" }).returning().get().requirement_id;
  q2 = db.insert(requirements).values({ rfp_id, requirement_text: "Describe backups.", normalized_requirement: "y", category: "security", source_label: "3.3.2" }).returning().get().requirement_id;
  db.insert(people).values([{ person_id: "p-nikki", name: "Nikki Parker" }, { person_id: "p-ryan", name: "Ryan Hale" }, { person_id: "p-dani", name: "Dani Smathers" }]).onConflictDoUpdate({ target: people.person_id, set: { name: sql`excluded.name` } }).run();
  answer = db.insert(response_items).values({ rfp_id, requirement_id: q1, version: 1, response_text: "We destroy it within 30 days of written instruction.", status: "drafted" }).returning().get().response_item_id;
  db.insert(response_items).values({ rfp_id, requirement_id: q2, version: 1, response_text: "Backups rotate every 35 days.", status: "drafted" }).run();
});

function link(reviewer = "p-ryan", target: { target_type: "response_item" | "sme_question" | "content_item"; target_id: string } = { target_type: "response_item", target_id: answer }) {
  const r = createReviewRequest(db, { ...target, reviewer_person_id: reviewer, requested_by: "nikki.parker", now: T0 });
  if (!r.ok) throw new Error(r.message);
  return r;
}

const comment = (requirement_id: string, body: string, for_person_id: string | null = null) => {
  const r = addComment(db, nikki, { rfp_id, requirement_id, body, for_person_id });
  if (!r.ok) throw new Error(r.message);
  return r.comment_id!;
};

describe("For on a comment (D-204, PR C)", () => {
  it("names anyone on People, and is refused for someone who is not", () => {
    expect(addComment(db, nikki, { rfp_id, requirement_id: q1, body: "Is 30 right?", for_person_id: "p-ryan" })).toMatchObject({ ok: true, message: "Commented on 3.3.1 for Ryan Hale." });
    const [e] = db.select().from(workflow_events).where(eq(workflow_events.event_type, "comment.added")).all();
    expect(e.metadata).toMatchObject({ for_person_id: "p-ryan" });
    expect(addComment(db, nikki, { rfp_id, requirement_id: q1, body: "Hm", for_person_id: "p-gone" })).toMatchObject({ ok: false });
    expect(db.select().from(answer_comments).all()).toHaveLength(1);
    const [t] = threadsByQuestion(db, rfp_id, ["p-ryan", "ryan.hale"]).get(q1)!;
    expect(t).toMatchObject({ for_name: "Ryan Hale", for_me: true });
    expect(threadsByQuestion(db, rfp_id, ["p-nikki", "nikki.parker"]).get(q1)![0].for_me).toBe(false);
  });

  it("waits on the person until their reply or a resolve, and a follow-up puts it back", () => {
    const ids = ["p-ryan", "ryan.hale"];
    const t = comment(q1, "Ryan, is 30 days still right?", "p-ryan");
    expect(threadsForYou(db, ids)).toMatchObject([{ thread_id: t, asked_by: "Nikki Parker", requirement_id: q1 }]);
    replyToThread(db, ryanSignedIn, { rfp_id, thread_id: t, body: "No, 15." });
    expect(threadsForYou(db, ids)).toEqual([]);
    replyToThread(db, nikki, { rfp_id, thread_id: t, body: "Even for the backups?" });
    expect(threadsForYou(db, ids)).toHaveLength(1);
    resolveThread(db, nikki, { rfp_id, thread_id: t });
    expect(threadsForYou(db, ids)).toEqual([]);
  });

  it("counts a reply from a Word file under their People name as theirs", () => {
    const t = comment(q1, "Ryan, is 30 days still right?", "p-ryan");
    db.transaction((tx) =>
      commentsFromWord(tx, {
        rfp_id,
        document_import_id: "imp-1",
        uploader: "nikki.parker",
        now: T0,
        comments: [
          { key: wordKey(t), parent: null, done: false, author: "Nikki Parker", date: T0.toISOString(), text: "Ryan, is 30 days still right?", on: q1, words: null },
          { key: "0ABCDEF1", parent: wordKey(t), done: false, author: "Ryan Hale", date: T0.toISOString(), text: "No, 15.", on: q1, words: null },
        ],
      }),
    );
    expect(threadsByQuestion(db, rfp_id, ["p-nikki"]).get(q1)![0].comments).toHaveLength(2);
    expect(threadsForYou(db, ["p-ryan", "ryan.hale"])).toEqual([]);
  });

  it("puts one act on the person's Today, closed by their reply", () => {
    const viewer = { ids: [personId("p-ryan"), actorId("ryan.hale")], keeper: false, role: "writer" as const };
    const t = comment(q1, "Ryan, is 30 days still right for this client? The MSA says 15.", "p-ryan");
    comment(q2, "Not for anyone.");
    const acts = openActs(db, viewer, T0).filter((a) => a.kind === "comment_for_you");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({
      id: `comment_for_you:${t}`,
      title: "Nikki asked you about 3.3.1",
      href: `/rfps/${rfp_id}/drafting/document?show=all#q-${q1}`,
      mine: true,
      formKind: "link",
    });
    expect(acts[0].evidenceSummary).toContain("The MSA says 15.");
    expect(openActs(db, { ...viewer, role: "viewer" }, T0).some((a) => a.kind === "comment_for_you")).toBe(false);
    expect(openActs(db, { ids: [personId("p-nikki"), actorId("nikki.parker")], keeper: false, role: "writer" }, T0).some((a) => a.kind === "comment_for_you")).toBe(false);
    replyToThread(db, ryanSignedIn, { rfp_id, thread_id: t, body: "No, 15." });
    expect(openActs(db, viewer, T0).some((a) => a.kind === "comment_for_you")).toBe(false);
  });
});

describe("comments on a review link (D-204, PR C)", () => {
  it("shows the open threads on the link's own question, and nothing else", () => {
    const mine = comment(q1, "Ryan, is 30 days still right?", "p-ryan");
    const other = comment(q1, "Lead with the desk.");
    const done = comment(q1, "Settled.");
    resolveThread(db, nikki, { rfp_id, thread_id: done });
    const gone = comment(q1, "Oops.");
    withdrawComment(db, nikki, { rfp_id, comment_id: gone });
    comment(q2, "Backups are someone else's.");
    const { request } = link();
    const threads = threadsOnLink(db, request);
    expect(threads.map((t) => t.thread_id).sort()).toEqual([mine, other].sort());
    expect(threads.find((t) => t.thread_id === mine)).toMatchObject({ for_you: true, for_name: "Ryan Hale", comments: [{ author: "Nikki Parker", outside: false, from: null }] });
    expect(threads.find((t) => t.thread_id === other)!.for_you).toBe(false);
  });

  it("shows them on an expert question's link too, and none on a library link", () => {
    const t = comment(q1, "Ryan, is 30 days still right?");
    const sq = db.insert(sme_questions).values({ rfp_id, requirement_id: q1, subject: "Retention", body: "How long?", domain: "security" } as never).returning().get();
    expect(threadsOnLink(db, link("p-ryan", { target_type: "sme_question", target_id: sq.sme_question_id }).request).map((x) => x.thread_id)).toEqual([t]);
    const item = db.insert(content_items).values({ title: "Retention", content_type: "atomic_answer", content_text_or_reference: "30 days.", content_hash: "h", origin: "responsive_export" }).returning().get();
    expect(threadsOnLink(db, link("p-ryan", { target_type: "content_item", target_id: item.content_item_id }).request)).toEqual([]);
  });

  it("lands a reply under the reviewer's name, from the link, with the link's own event", () => {
    const t = comment(q1, "Ryan, is 30 days still right?", "p-ryan");
    const { token, request } = link();
    expect(replyOnLink(db, { token, thread_id: t, body: "  No, 15.  ", now: T0 })).toEqual({ ok: true, message: "Thanks, Ryan. Your reply is on the comment." });
    const row = db.select().from(answer_comments).where(eq(answer_comments.via, "review_link")).get()!;
    expect(row).toMatchObject({ thread_id: t, ordinal: 1, body: "No, 15.", author_id: "p-ryan", author_name: "Ryan Hale" });
    const [e] = db.select().from(workflow_events).where(eq(workflow_events.event_type, "comment.replied")).all();
    expect(e).toMatchObject({ actor_id: "p-ryan", actor_type: "user", correlation_id: request.review_id, related_object_id: row.comment_id });
    expect(e.metadata).toMatchObject({ via: "review_link", review_id: request.review_id, thread_id: t, label: "3.3.1" });
    expect(JSON.stringify(e)).not.toContain(token);
    // The team reads it as words from outside, and it closes the act on Ryan's Today.
    const [view] = threadsByQuestion(db, rfp_id, ["p-nikki", "nikki.parker"]).get(q1)!;
    expect(view.comments[1]).toMatchObject({ author: "Ryan Hale", outside: true, via: "review_link", mine: false });
    expect(threadsForYou(db, ["p-ryan", "ryan.hale"])).toEqual([]);
    // Replying doesn't spend the link: the review is still theirs to record.
    expect(replyOnLink(db, { token, thread_id: t, body: "And backups too.", now: T0 }).ok).toBe(true);
  });

  it("reaches only the open threads on its own question, while the link is open", () => {
    const onOther = comment(q2, "Backups?");
    const resolved = comment(q1, "Settled.");
    resolveThread(db, nikki, { rfp_id, thread_id: resolved });
    const open = comment(q1, "Is 30 right?");
    const reply = replyToThread(db, nikki, { rfp_id, thread_id: open, body: "Ryan?" });
    const { token, request } = link();
    expect(replyOnLink(db, { token, thread_id: onOther, body: "x", now: T0 })).toEqual({ ok: false, message: "That comment is not on this link." });
    expect(replyOnLink(db, { token, thread_id: resolved, body: "x", now: T0 })).toMatchObject({ ok: false });
    // A reply's id isn't a thread.
    expect(replyOnLink(db, { token, thread_id: reply.ok ? reply.comment_id! : "", body: "x", now: T0 })).toEqual({ ok: false, message: "That comment is not on this link." });
    expect(replyOnLink(db, { token, thread_id: open, body: "   ", now: T0 })).toEqual({ ok: false, message: "Write the reply first." });
    expect(replyOnLink(db, { token, thread_id: open, body: "x".repeat(2001), now: T0 })).toMatchObject({ ok: false });
    expect(replyOnLink(db, { token: "not-a-real-token-at-all-000000", thread_id: open, body: "x", now: T0 })).toMatchObject({ ok: false });
    expect(replyOnLink(db, { token, thread_id: open, body: "x", now: new Date(T0.getTime() + 15 * 86_400_000) })).toMatchObject({ ok: false, message: expect.stringContaining("expired") });
    revokeReviewRequest(db, { review_id: request.review_id, actor_id: "nikki.parker" });
    expect(replyOnLink(db, { token, thread_id: open, body: "x", now: T0 })).toMatchObject({ ok: false, message: expect.stringContaining("withdrawn") });
    expect(db.select().from(answer_comments).where(eq(answer_comments.via, "review_link")).all()).toEqual([]);
  });

  it("closes with the review, and takes a bounded number of replies", () => {
    const t = comment(q1, "Is 30 right?");
    const { token } = link();
    for (let i = 0; i < LINK_REPLY_MAX; i++) expect(replyOnLink(db, { token, thread_id: t, body: `Reply ${i}`, now: T0 }).ok).toBe(true);
    expect(replyOnLink(db, { token, thread_id: t, body: "One more", now: T0 })).toMatchObject({ ok: false, message: expect.stringContaining("as many replies") });
    const second = link("p-dani");
    expect(recordReview(db, { token: second.token, action: "approve_accurate", now: T0 }).ok).toBe(true);
    expect(replyOnLink(db, { token: second.token, thread_id: t, body: "Late", now: T0 })).toMatchObject({ ok: false, message: expect.stringContaining("closed") });
  });
});
