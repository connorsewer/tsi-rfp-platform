import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { openDb, type Db } from "@/lib/domain/db";
import { answer_comments, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { COMMENT_ACTIONS } from "./comment-actions";
import { addComment, editComment, openCounts, reopenThread, replyToThread, resolveThread, threadsByQuestion, withdrawComment } from "./comments";

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const neil: Principal = { person_id: "p-neil", actor_id: "neil.thomas", role: "writer", via: "button", correlation_id: "c2" };
const viewer: Principal = { ...neil, role: "viewer" };
const V1 = "TSI retains account data for the term and destroys it within 30 days of written instruction.";

let db: Db;
let rfp_id: string;
let requirement_id: string;
let item1: string;

function version(n: number, text: string) {
  return db.insert(response_items).values({ rfp_id, requirement_id, version: n, response_text: text, status: "drafted" }).returning().get().response_item_id;
}

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Retention", issuer_name: "Lakeview County", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get().rfp_id;
  requirement_id = db.insert(requirements).values({ rfp_id, requirement_text: "Describe data retention.", normalized_requirement: "x", category: "security", source_label: "3.3.1" }).returning().get().requirement_id;
  db.insert(people).values([{ person_id: "p-nikki", name: "Nikki Parker" }, { person_id: "p-neil", name: "Neil Thomas" }]).run();
  item1 = version(1, V1);
});

const events = (type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();
const only = () => threadsByQuestion(db, rfp_id, ["p-nikki", "nikki.parker"]).get(requirement_id) ?? [];

describe("a comment on an answer's words", () => {
  it("lands once, on the words it quotes, under the person's name, with one event", () => {
    const r = addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "within 30 days", body: "Ryan, is 30 days still right?" });
    expect(r).toMatchObject({ ok: true, message: "Commented on 3.3.1." });
    const [t] = only();
    expect(t).toMatchObject({ quote: "within 30 days", words: "within 30 days", was: null, resolved: null });
    expect(t.comments[0]).toMatchObject({ author: "Nikki Parker", mine: true, outside: false, body: "Ryan, is 30 days still right?", withdrawable: true });
    const [e] = events("comment.added");
    expect(e).toMatchObject({ actor_id: "nikki.parker", rfp_id, related_object_type: "answer_comment" });
    expect(e.metadata).toMatchObject({ label: "3.3.1", on_words: true, anchor_version: 1, via: "button" });
    expect(db.select().from(answer_comments).get()).toMatchObject({ via: "app", author_name: "Nikki Parker", anchor_start: V1.indexOf("within 30 days") });
  });

  it("is refused for words the version doesn't hold, and for an empty or overlong body", () => {
    expect(addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "within 90 days", body: "Hm" })).toMatchObject({ ok: false });
    expect(addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "T", body: "Hm" })).toEqual({ ok: false, message: "Select a few more words to comment on." });
    expect(addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: null, body: "   " })).toEqual({ ok: false, message: "Write the comment first." });
    expect(addComment(db, nikki, { rfp_id, requirement_id, body: "x".repeat(2001) })).toMatchObject({ ok: false });
    expect(addComment(db, nikki, { rfp_id, requirement_id, quote: "within 30 days", body: "Which version?" })).toMatchObject({ ok: false });
    expect(db.select().from(answer_comments).all()).toHaveLength(0);
    expect(events("comment.added")).toHaveLength(0);
  });

  it("on the whole answer has no words to mark", () => {
    addComment(db, nikki, { rfp_id, requirement_id, body: "Lead with the 24/7 desk." });
    expect(only()[0]).toMatchObject({ quote: "", words: null, was: null, at: null });
  });

  it("follows its words into a later version, and says when they went", () => {
    addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "within 30 days", body: "Check this." });
    version(2, `We are certified. ${V1}`);
    expect(only()[0]).toMatchObject({ words: "within 30 days", at: `We are certified. ${V1}`.indexOf("within 30 days") });
    version(3, V1.replace("30", "15"));
    expect(only()[0]).toMatchObject({ words: null, at: null, was: "Was on “within 30 days”, changed in version 3." });
  });
});

describe("a thread", () => {
  const start = () => addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "within 30 days", body: "Is 30 right?" }) as { comment_id: string };

  it("takes flat replies in order, and a reply opens a resolved thread again", () => {
    const { comment_id: thread_id } = start();
    expect(replyToThread(db, neil, { rfp_id, thread_id, body: "No, 15." })).toMatchObject({ ok: true, message: "Replied on 3.3.1." });
    expect(resolveThread(db, nikki, { rfp_id, thread_id })).toMatchObject({ ok: true });
    expect(resolveThread(db, nikki, { rfp_id, thread_id })).toMatchObject({ ok: false });
    expect(only()[0].resolved).toMatchObject({ by: "Nikki Parker", note: null });
    expect(openCounts(db, rfp_id).get(requirement_id)).toBeUndefined();
    expect(replyToThread(db, neil, { rfp_id, thread_id, body: "One more thing." })).toMatchObject({ ok: true, message: "Replied on 3.3.1 and opened the thread again." });
    const [t] = only();
    expect(t.resolved).toBeNull();
    expect(t.comments.map((c) => [c.author, c.body])).toEqual([
      ["Nikki Parker", "Is 30 right?"],
      ["Neil Thomas", "No, 15."],
      ["Neil Thomas", "One more thing."],
    ]);
    // Both replies share a timestamp, so read them by what they say rather than by row order.
    const replied = events("comment.replied").map((e) => e.metadata as { reopened?: boolean; thread_id: string });
    expect(replied.filter((m) => m.reopened)).toEqual([expect.objectContaining({ reopened: true, thread_id })]);
    expect(replied).toHaveLength(2);
    expect(openCounts(db, rfp_id).get(requirement_id)).toBe(1);
  });

  it("is resolved and reopened only by a person's act, each with its event", () => {
    const { comment_id: thread_id } = start();
    resolveThread(db, neil, { rfp_id, thread_id });
    expect(reopenThread(db, nikki, { rfp_id, thread_id })).toMatchObject({ ok: true });
    expect(reopenThread(db, nikki, { rfp_id, thread_id })).toMatchObject({ ok: false, message: "It is open already." });
    expect(events("comment.resolved")).toHaveLength(1);
    expect(events("comment.reopened")).toHaveLength(1);
  });

  it("changes words only for their author, and keeps the earlier words", () => {
    const { comment_id } = start();
    expect(editComment(db, neil, { rfp_id, comment_id, body: "Not mine." })).toMatchObject({ ok: false });
    expect(editComment(db, nikki, { rfp_id, comment_id, body: "Is 30 days right for this client?" })).toMatchObject({ ok: true });
    const row = db.select().from(answer_comments).where(eq(answer_comments.comment_id, comment_id)).get()!;
    expect(row.body).toBe("Is 30 days right for this client?");
    expect(row.history).toEqual([{ body: "Is 30 right?", by: "nikki.parker", at: expect.any(String) }]);
    expect(events("comment.edited")[0]).toMatchObject({ previous_state: "Is 30 right?", new_state: "Is 30 days right for this client?" });
    expect(only()[0].comments[0].edited).toBe(true);
  });

  it("is withdrawn by its author while nobody has answered, and the row stays", () => {
    const { comment_id: thread_id } = start();
    const reply = replyToThread(db, neil, { rfp_id, thread_id, body: "No, 15." }) as { comment_id: string };
    expect(withdrawComment(db, nikki, { rfp_id, comment_id: thread_id })).toEqual({ ok: false, message: "Someone has replied, so it stays. Resolve the thread instead." });
    expect(withdrawComment(db, nikki, { rfp_id, comment_id: reply.comment_id })).toMatchObject({ ok: false });
    expect(withdrawComment(db, neil, { rfp_id, comment_id: reply.comment_id })).toMatchObject({ ok: true });
    expect(withdrawComment(db, nikki, { rfp_id, comment_id: thread_id })).toMatchObject({ ok: true });
    expect(only()).toEqual([]);
    expect(db.select().from(answer_comments).all()).toHaveLength(2);
    expect(events("comment.withdrawn")).toHaveLength(2);
  });

  it("lists open threads in the order of their words, the whole answer's last, then the resolved", () => {
    const late = addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "written instruction", body: "b" }) as { comment_id: string };
    const whole = addComment(db, nikki, { rfp_id, requirement_id, body: "c" }) as { comment_id: string };
    const early = addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "account data", body: "a" }) as { comment_id: string };
    resolveThread(db, nikki, { rfp_id, thread_id: early.comment_id });
    const done = addComment(db, nikki, { rfp_id, requirement_id, response_item_id: item1, quote: "the term", body: "d" }) as { comment_id: string };
    expect(only().map((t) => t.thread_id)).toEqual([done.comment_id, late.comment_id, whole.comment_id, early.comment_id]);
  });
});

describe("the comment acts", () => {
  it("are writers' acts Undo this turn reverses (D-211), refused to a viewer and on a closed RFP", async () => {
    for (const def of Object.values(COMMENT_ACTIONS)) expect(def).toMatchObject({ class: "do", who: "writer", undo: "reversed" });
    const add = { rfp_id, requirement_id, response_item_id: item1, quote: "within 30 days", body: "Is 30 right?" };
    expect(isActionRefusal(await runAction(COMMENT_ACTIONS.comment_add, viewer, add, { db }))).toBe(true);
    expect(await runAction(COMMENT_ACTIONS.comment_add, nikki, add, { db })).toMatchObject({ ok: true });
    db.update(rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    expect(isActionRefusal(await runAction(COMMENT_ACTIONS.comment_add, nikki, add, { db }))).toBe(true);
  });
});
