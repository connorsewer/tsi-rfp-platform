import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_desks, expert_pages, people, requirements, response_items, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { deskEntries, makeExpertRequest, moveQuestionToExpert, openDeskFor } from "./expert-desk";
import { createReviewRequest, entryRef, hashToken, recordExpertAnswer, recordReview, resolveReviewLink, revokeReviewRequest } from "./review-links";

const T0 = new Date("2026-09-23T12:00:00.000Z");
const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60 * 1000);

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const other = db.insert(rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", line_of_business: "TSI_CANADA" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe MFA.", normalized_requirement: "mfa", category: "security", source_label: "4.01" }).returning().get();
  const answer = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 1, response_text: "We use MFA." }).returning().get();
  const dana = db.insert(people).values({ name: "Dana Reyes", department: "Security" }).returning().get();
  const lee = db.insert(people).values({ name: "Lee Park", department: "Legal" }).returning().get();
  const question = (rfp_id: string, who: string | null, subject = "Does MFA cover vendors?") =>
    db
      .insert(sme_questions)
      .values({ rfp_id, requirement_id: rfp_id === rfp.rfp_id ? req.requirement_id : null, domain: "information_security", sme_person_id: who, subject, body: "Body", status: "awaiting_response", dispatch_approved_at: T0.toISOString(), dispatch_approved_by: "nikki.parker", due_at: days(3).toISOString() })
      .returning()
      .get();
  const send = (q: { sme_question_id: string; sme_person_id: string | null }, now = T0) =>
    makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: q.sme_person_id!, requested_by: "nikki.parker", requested_action: "Does MFA cover vendors?", due_at: days(3).toISOString(), now });
  return { db, rfp, other, answer, dana, lee, question, send };
}

describe("one expert link per person per RFP (D-212)", () => {
  it("makes the link once and puts later questions on it", () => {
    const { db, rfp, dana, question, send } = seed();
    const q1 = question(rfp.rfp_id, dana.person_id);
    const q2 = question(rfp.rfp_id, dana.person_id, "Is the SOC 2 current?");
    const first = send(q1);
    if (!first.ok) throw new Error(first.message);
    expect(first.path).toMatch(/^\/r\//);
    const second = send(q2, days(5));
    if (!second.ok) throw new Error(second.message);
    // No second link: the question is on the one they have, and its expiry moved on.
    expect(second.token).toBeNull();
    expect(second.desk.desk_id).toBe(first.desk.desk_id);
    expect(db.select().from(expert_desks).all()).toHaveLength(1);
    expect(second.desk.expires_at).toBe(days(19).toISOString());
    const token = first.token!;
    const entries = deskEntries(db, openDeskFor(db, rfp.rfp_id, dana.person_id)!, token, days(6));
    expect(entries.map((e) => e.title).sort()).toEqual(["Does MFA cover vendors?", "Is the SOC 2 current?"]);
    expect(entries.every((e) => e.link.state === "open")).toBe(true);
    // First link made at day 0 would have lapsed at day 14; routing more on day 5 keeps it good.
    expect(resolveReviewLink(db, entryRef(token, entries[0].link.state === "open" ? entries[0].link.request.review_id : ""), days(16)).state).toBe("open");
  });

  it("stores only a hash and keeps the token out of the record", () => {
    const { db, rfp, dana, question, send } = seed();
    const made = send(question(rfp.rfp_id, dana.person_id));
    if (!made.ok) throw new Error(made.message);
    // D-273: the token shown is the person's link across RFPs; the RFP's desk is its record.
    const row = db.select().from(expert_pages).get()!;
    expect(row.token_hash).toBe(hashToken(made.token!));
    expect(JSON.stringify(row)).not.toContain(made.token!);
    expect(db.select().from(expert_desks).get()!.token_hash).not.toBe(hashToken(made.token!));
    const events = db.select().from(workflow_events).where(inArray(workflow_events.event_type, ["expert_desk.created", "expert_page.created"])).all();
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events.map((e) => e.metadata))).not.toContain(made.token!);
  });

  it("keeps each RFP's record apart, gives a person one link across RFPs, and keeps another person's items off it (D-273)", () => {
    const { db, rfp, other, dana, lee, question, send } = seed();
    const a = send(question(rfp.rfp_id, dana.person_id));
    const b = send(question(other.rfp_id, dana.person_id));
    const c = send(question(rfp.rfp_id, lee.person_id));
    if (!a.ok || !b.ok || !c.ok) throw new Error("send failed");
    expect(new Set([a.desk.desk_id, b.desk.desk_id, c.desk.desk_id]).size).toBe(3);
    // Dana's second RFP went on the link she already has.
    expect(b.token).toBeNull();
    expect(b.page.page_id).toBe(a.page.page_id);
    expect(c.page.page_id).not.toBe(a.page.page_id);
    expect(deskEntries(db, a.desk, a.token!, T0)).toHaveLength(1);
    // Her link opens her items on both RFPs, and never Lee's.
    const others = db.select().from(review_requests).where(eq(review_requests.rfp_id, other.rfp_id)).get()!;
    expect(resolveReviewLink(db, entryRef(a.token!, others.review_id), T0).state).toBe("open");
    const lees = db.select().from(review_requests).where(eq(review_requests.reviewer_person_id, lee.person_id)).get()!;
    expect(resolveReviewLink(db, entryRef(a.token!, lees.review_id), T0).state).toBe("unknown");
    expect(resolveReviewLink(db, entryRef("x".repeat(43), lees.review_id), T0).state).toBe("unknown");
  });

  it("lets the expert answer through the link as themselves, and spends only that item", () => {
    const { db, rfp, dana, question, send } = seed();
    const q1 = question(rfp.rfp_id, dana.person_id);
    const q2 = question(rfp.rfp_id, dana.person_id, "Second");
    const made = send(q1);
    if (!made.ok) throw new Error(made.message);
    send(q2);
    const [one, two] = deskEntries(db, made.desk, made.token!, T0);
    const done = recordExpertAnswer(db, { token: one.token, answer_text: "Yes, vendors too.", now: days(1) });
    expect(done.ok).toBe(true);
    const answered = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, q1.sme_question_id)).get()!;
    expect(answered.answer_text).toBe("Yes, vendors too.");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.answered")).get()).toMatchObject({ actor_id: dana.person_id });
    // The other stays open on the same link; the answered one can't be answered twice.
    expect(resolveReviewLink(db, two.token, days(1)).state).toBe("open");
    expect(recordExpertAnswer(db, { token: one.token, answer_text: "again", now: days(1) }).ok).toBe(false);
  });

  it("carries answer reviews on the same link", () => {
    const { db, rfp, answer, dana, question, send } = seed();
    const made = send(question(rfp.rfp_id, dana.person_id));
    if (!made.ok) throw new Error(made.message);
    const review = makeExpertRequest(db, { target_type: "response_item", target_id: answer.response_item_id, reviewer_person_id: dana.person_id, requested_by: "nikki.parker", now: T0 });
    if (!review.ok) throw new Error(review.message);
    expect(review.token).toBeNull();
    const entries = deskEntries(db, made.desk, made.token!, T0);
    expect(entries.map((e) => e.kind).sort()).toEqual(["answer", "question"]);
    expect(entries.find((e) => e.kind === "answer")!.title).toBe("Check the answer to 4.01");
    const recorded = recordReview(db, { token: entries.find((e) => e.kind === "answer")!.token, action: "approve_accurate", now: days(1) });
    expect(recorded.ok).toBe(true);
  });

  it("replaces the link when asked again for something already out to them, and the old one stops", () => {
    const { db, rfp, dana, question, send } = seed();
    const q = question(rfp.rfp_id, dana.person_id);
    const first = send(q);
    const again = send(q, days(1));
    if (!first.ok || !again.ok) throw new Error("send failed");
    expect(again.replaced).toBe(true);
    expect(again.token).not.toBeNull();
    expect(again.token).not.toBe(first.token);
    expect(db.select().from(review_requests).all()).toHaveLength(1);
    expect(openDeskFor(db, rfp.rfp_id, dana.person_id)!.desk_id).toBe(again.desk.desk_id);
    const entry = db.select().from(review_requests).get()!;
    expect(resolveReviewLink(db, entryRef(first.token!, entry.review_id), days(1)).state).toBe("revoked");
    expect(resolveReviewLink(db, entryRef(again.token!, entry.review_id), days(1)).state).toBe("open");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_desk.replaced")).all()).toHaveLength(1);
  });

  it("lists a link made before this on the person's link too, and it keeps working on its own", () => {
    const { db, rfp, dana, question, send } = seed();
    const old = question(rfp.rfp_id, dana.person_id, "Old one");
    const legacy = createReviewRequest(db, { target_type: "sme_question", target_id: old.sme_question_id, reviewer_person_id: dana.person_id, requested_by: "nikki.parker", now: T0 });
    if (!legacy.ok) throw new Error(legacy.message);
    const fresh = send(question(rfp.rfp_id, dana.person_id, "New one"));
    if (!fresh.ok) throw new Error(fresh.message);
    const entries = deskEntries(db, fresh.desk, fresh.token!, T0);
    expect(entries.map((e) => e.title).sort()).toEqual(["New one", "Old one"]);
    expect(resolveReviewLink(db, legacy.token, T0).state).toBe("open");
    expect(recordExpertAnswer(db, { token: legacy.token, answer_text: "ok", now: days(1) }).ok).toBe(true);
    expect(deskEntries(db, fresh.desk, fresh.token!, days(1)).find((e) => e.title === "Old one")!.link.state).toBe("completed");
  });

  it("drops a withdrawn item from the list and leaves the others open", () => {
    const { db, rfp, dana, question, send } = seed();
    const made = send(question(rfp.rfp_id, dana.person_id));
    if (!made.ok) throw new Error(made.message);
    send(question(rfp.rfp_id, dana.person_id, "Second"));
    revokeReviewRequest(db, { review_id: made.request.review_id, actor_id: "nikki.parker", now: T0 });
    const left = deskEntries(db, made.desk, made.token!, T0);
    expect(left.map((e) => e.title)).toEqual(["Second"]);
  });

  it("closes every item when the link lapses, and routing something new makes a fresh link while the old one stays dead", () => {
    const { db, rfp, dana, question, send } = seed();
    const made = send(question(rfp.rfp_id, dana.person_id));
    if (!made.ok) throw new Error(made.message);
    const id = made.request.review_id;
    expect(resolveReviewLink(db, entryRef(made.token!, id), days(14)).state).toBe("expired");
    const more = send(question(rfp.rfp_id, dana.person_id, "Later"), days(15));
    if (!more.ok) throw new Error(more.message);
    expect(more.token).not.toBeNull();
    expect(more.replaced).toBe(true);
    expect(resolveReviewLink(db, entryRef(made.token!, id), days(16)).state).toBe("revoked");
    expect(resolveReviewLink(db, entryRef(more.token!, id), days(16)).state).toBe("open");
  });

  it("moves a question between people's links when it is passed on", () => {
    const { db, rfp, dana, lee, question, send } = seed();
    const q = question(rfp.rfp_id, dana.person_id);
    const danas = send(q);
    const lees = send(question(rfp.rfp_id, lee.person_id, "Lee's own"));
    if (!danas.ok || !lees.ok) throw new Error("send failed");
    const moved = moveQuestionToExpert(db, { sme_question_id: q.sme_question_id, sme_person_id: lee.person_id, actor_id: "nikki.parker", now: days(1) });
    expect(moved).toMatchObject({ ok: true, changed: true, onto_link: true, links_stopped: 1 });
    expect(deskEntries(db, danas.desk, danas.token!, days(1))).toHaveLength(0);
    expect(deskEntries(db, lees.desk, lees.token!, days(1)).map((e) => e.title).sort()).toEqual(["Does MFA cover vendors?", "Lee's own"]);
    // The earlier person's address for it no longer opens anything.
    const gone = db.select().from(review_requests).where(eq(review_requests.reviewer_person_id, dana.person_id)).get()!;
    expect(resolveReviewLink(db, entryRef(danas.token!, gone.review_id), days(1)).state).toBe("revoked");
  });

  it("leaves a passed-on question without a link when the new person has none yet", () => {
    const { db, rfp, dana, lee, question, send } = seed();
    const q = question(rfp.rfp_id, dana.person_id);
    send(q);
    const moved = moveQuestionToExpert(db, { sme_question_id: q.sme_question_id, sme_person_id: lee.person_id, actor_id: "nikki.parker", now: days(1) });
    expect(moved).toMatchObject({ ok: true, onto_link: false, links_stopped: 1 });
    expect(openDeskFor(db, rfp.rfp_id, lee.person_id)).toBeNull();
  });

  it("passes a question to someone whose link has lapsed without reviving it or making a new one", () => {
    const { db, rfp, dana, lee, question, send } = seed();
    const q = question(rfp.rfp_id, dana.person_id);
    send(q);
    const lees = send(question(rfp.rfp_id, lee.person_id, "Lee's own"));
    if (!lees.ok) throw new Error(lees.message);
    const moved = moveQuestionToExpert(db, { sme_question_id: q.sme_question_id, sme_person_id: lee.person_id, actor_id: "nikki.parker", now: days(20) });
    expect(moved).toMatchObject({ ok: true, onto_link: false });
    expect(db.select().from(expert_desks).where(eq(expert_desks.person_id, lee.person_id)).all()).toEqual([expect.objectContaining({ desk_id: lees.desk.desk_id, status: "open" })]);
    expect(deskEntries(db, lees.desk, lees.token!, days(20)).map((e) => e.title)).toEqual(["Lee's own"]);
  });

  it("refuses an address that isn't a real link's", () => {
    const { db } = seed();
    expect(resolveReviewLink(db, `${"a".repeat(43)}~nope`, T0).state).toBe("unknown");
    expect(resolveReviewLink(db, `a~b~c${"d".repeat(40)}`, T0).state).toBe("unknown");
  });
});
