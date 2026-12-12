import { ensureFts, indexContentItem } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { promoteContentItem } from "@/lib/domain/trust";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { expertQuestionFor } from "./review-packet";
import { setQuestionWords } from "./sme";
import { createReviewRequest, EXPERT_SAVED_FIRST, hashToken, recordExpertAnswer, recordReview, resolveReviewLink, reviewRequestsFor, revokeReviewRequest } from "./review-links";

const T0 = new Date("2026-09-23T12:00:00.000Z");
const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60 * 1000);

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, requirement_text: "Describe MFA.", normalized_requirement: "mfa", category: "security", source_label: "4.01" })
    .returning()
    .get();
  const answer = db
    .insert(response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 2, response_text: "We use MFA.", retrieval_snapshot_id: "snap-1" })
    .returning()
    .get();
  const dani = db.insert(people).values({ name: "Danielle (Dani) Smathers", department: "Client Audits" }).returning().get();
  const make = () => {
    const r = createReviewRequest(db, { target_type: "response_item", target_id: answer.response_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", requested_action: "Confirm MFA coverage.", now: T0 });
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  return { db, rfp, answer, dani, make };
}

const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();

describe("review links (D-018)", () => {
  it("stores only a hash, binds the version and snapshot, and expires in 14 days", () => {
    const { db, answer, make } = seed();
    const { token, request, path } = make();
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(path).toBe(`/r/${token}`);
    const stored = db.select().from(review_requests).get()!;
    expect(stored.token_hash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(request).toMatchObject({ target_id: answer.response_item_id, version: 2, retrieval_snapshot_id: "snap-1", status: "open" });
    expect(request.expires_at).toBe(days(14).toISOString());
    const [created] = eventsOf(db, "review_request.created");
    expect(created).toMatchObject({ actor_id: "nikki.parker", actor_type: "user" });
    expect(JSON.stringify(created.metadata)).not.toContain(token);
  });

  it("reads without writing, and expiry is computed from the clock", () => {
    const { db, make } = seed();
    const { token } = make();
    expect(resolveReviewLink(db, token, days(13)).state).toBe("open");
    expect(resolveReviewLink(db, token, days(14)).state).toBe("expired");
    expect(resolveReviewLink(db, "not-a-real-token-at-all-000000", T0).state).toBe("unknown");
    expect(db.select().from(review_requests).get()!.status).toBe("open");
  });

  it("records the named reviewer as the actor, once, with via review_link", () => {
    const { db, dani, make } = seed();
    const { token } = make();
    const result = recordReview(db, { token, action: "approve_accurate", now: days(1) });
    expect(result.ok).toBe(true);
    expect(result.ok && result.message).toBe("Thanks, Dani. Your review is recorded for version 2.");
    const [recorded] = eventsOf(db, "review_request.recorded");
    expect(recorded).toMatchObject({ actor_type: "user", actor_id: dani.person_id, previous_state: "open", new_state: "completed" });
    expect(recorded.metadata).toMatchObject({ via: "review_link", action: "approve_accurate", version: 2, retrieval_snapshot_id: "snap-1" });
    // Spent: the link can't record a second time.
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) }).ok).toBe(false);
    expect(eventsOf(db, "review_request.recorded")).toHaveLength(1);
  });

  it.each([
    ["no action", { action: "" }, /six actions/],
    ["a reason missing on return", { action: "return_for_clarification" }, /Say why/],
    ["conditions missing", { action: "approve_with_conditions", reason: "ok" }, /conditions/],
    ["a domain missing", { action: "ask_other_domain", reason: "pricing" }, /domain/],
    ["an empty edit", { action: "edit_and_approve", reason: "tighten", edited_text: " " }, /needs text/],
  ])("refuses %s and writes nothing", (_, patch, message) => {
    const { db, make } = seed();
    const { token } = make();
    const result = recordReview(db, { token, now: days(1), ...patch });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(message);
    expect(db.select().from(review_requests).get()!.status).toBe("open");
    expect(eventsOf(db, "review_request.recorded")).toHaveLength(0);
  });

  it("refuses every approve outcome, edits included, while our checks block a claim, and still takes what's wrong (D-253)", () => {
    const { db, answer, make } = seed();
    db.update(response_items).set({ governance_flags: [{ kind: "citation_check", verdict: "blocked", claim_text: "We use MFA.", detail: "No source says so." }] }).where(eq(response_items.response_item_id, answer.response_item_id)).run();
    const { token } = make();
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) })).toMatchObject({ ok: false, message: expect.stringMatching(/blocked a claim/) });
    expect(recordReview(db, { token, action: "approve_with_conditions", reason: "Fine if fixed.", conditions: "Drop HITRUST.", now: days(1) })).toMatchObject({ ok: false, message: expect.stringMatching(/blocked a claim/) });
    expect(recordReview(db, { token, action: "edit_and_approve", reason: "Dropped HITRUST.", edited_text: "We use MFA everywhere.", now: days(1) })).toMatchObject({ ok: false, message: expect.stringMatching(/blocked a claim/) });
    expect(recordReview(db, { token, action: "return_for_clarification", reason: "Which MFA?", now: days(1) }).ok).toBe(true);
  });

  it("lets a plain approve stand over a contradicted claim; only blocked claims refuse it", () => {
    const { db, answer, make } = seed();
    db.update(response_items).set({ governance_flags: [{ kind: "citation_check", verdict: "red", claim_text: "We use MFA.", detail: "A source says otherwise." }] }).where(eq(response_items.response_item_id, answer.response_item_id)).run();
    const { token } = make();
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) }).ok).toBe(true);
  });

  it("an expert's edit of an answer changed at TSI since the link was made keeps their words and asks for a new link (D-430)", () => {
    const { db, answer, make } = seed();
    const { token } = make();
    db.insert(response_items).values({ ...answer, response_item_id: "newer", version: answer.version + 1, response_text: "Neil's newer words.", edited_by: "neil.writer" }).run();
    const r = recordReview(db, { token, action: "edit_and_approve", reason: "Tightened.", edited_text: "My words.", now: days(1) });
    expect(r).toEqual({ ok: false, message: EXPERT_SAVED_FIRST });
    expect(r.ok === false && r.message).not.toMatch(/reload/i);
  });

  it("edit and approve writes a new answer version as the reviewer, never an approval", () => {
    const { db, dani, answer, make } = seed();
    const { token } = make();
    const result = recordReview(db, { token, action: "edit_and_approve", reason: "Service accounts are exempt", edited_text: "We use MFA for every user.", now: days(1) });
    expect(result.ok).toBe(true);
    const v3 = db.select().from(response_items).where(eq(response_items.version, 3)).get()!;
    expect(v3).toMatchObject({ response_text: "We use MFA for every user.", edited_by: dani.person_id, owner_approved_by: null });
    expect(db.select().from(review_requests).get()!.result_response_item_id).toBe(v3.response_item_id);
    // The old link now points at a superseded version.
    expect(resolveReviewLink(db, token, days(1)).state).toBe("completed");
    const second = createReviewRequest(db, { target_type: "response_item", target_id: answer.response_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    expect(second.ok && resolveReviewLink(db, second.token, days(1))).toMatchObject({ state: "open", superseded: { latest_version: 3 } });
    expect(second.ok && recordReview(db, { token: second.token, action: "approve_accurate", now: days(1) }).ok).toBe(false);
  });

  it("refuses expired and withdrawn links", () => {
    const { db, make } = seed();
    const a = make();
    expect(recordReview(db, { token: a.token, action: "approve_accurate", now: days(15) })).toMatchObject({ ok: false, message: expect.stringMatching(/expired/) });
    const b = make();
    expect(revokeReviewRequest(db, { review_id: b.request.review_id, actor_id: "nikki.parker", now: days(1) }).ok).toBe(true);
    expect(recordReview(db, { token: b.token, action: "approve_accurate", now: days(1) })).toMatchObject({ ok: false, message: expect.stringMatching(/withdrawn/) });
    expect(revokeReviewRequest(db, { review_id: b.request.review_id, actor_id: "nikki.parker" }).ok).toBe(false);
    expect(eventsOf(db, "review_request.revoked")).toHaveLength(1);
  });

  it("writes a library edit as the entry's next version and never changes trust", () => {
    const { db, dani } = seed();
    const item = db
      .insert(content_items)
      .values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "We use MFA.", content_hash: "h", origin: "responsive_export" })
      .returning()
      .get();
    const link = createReviewRequest(db, { target_type: "content_item", target_id: item.content_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    expect(link.ok).toBe(true);
    if (!link.ok) return;
    expect(recordReview(db, { token: link.token, action: "edit_and_approve", reason: "Current wording", edited_text: "We enforce MFA.", now: days(1) }).ok).toBe(true);
    const after = db.select().from(content_items).get()!;
    expect(after).toMatchObject({ trust_status: "imported_unreviewed", content_text_or_reference: "We enforce MFA.", version: 2 });
    expect(db.select().from(review_requests).get()!.edited_text).toBe("We enforce MFA.");
  });

  it("holds an entry out of drafting when an expert says TSI can't support it, until its owner decides", () => {
    const { db, dani } = seed();
    const item = db
      .insert(content_items)
      .values({ title: "Spanish-language agents", content_type: "atomic_answer", content_text_or_reference: "We staff Spanish-language agents around the clock.", content_hash: "h9", origin: "responsive_export", trust_status: "approved_trusted" })
      .returning()
      .get();
    ensureFts(db);
    indexContentItem(db, { content_item_id: item.content_item_id, title: item.title, body: item.content_text_or_reference, tags: "" });
    const found = () => searchContent(db, { query: "Spanish agents", usableOnly: true }).map((h) => h.content_item_id);
    expect(found()).toContain(item.content_item_id);
    const link = createReviewRequest(db, { target_type: "content_item", target_id: item.content_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    if (!link.ok) throw new Error(link.message);
    expect(recordReview(db, { token: link.token, action: "mark_unsupported", reason: "Only business hours now", now: days(1) }).ok).toBe(true);
    expect(found()).toEqual([]);
    expect(searchContent(db, { query: "Spanish agents" }).map((h) => h.content_item_id)).toContain(item.content_item_id);
    promoteContentItem(db, { content_item_id: item.content_item_id, to: "approved_with_conditions", actor_id: "nikki.parker", note: "Business hours only" });
    expect(found()).toContain(item.content_item_id);
  });

  it("lists an RFP's links with the reviewer and a computed expiry", () => {
    const { db, rfp, make } = seed();
    make();
    const [row] = reviewRequestsFor(db, rfp.rfp_id, days(20));
    expect(row).toMatchObject({ reviewer: "Danielle (Dani) Smathers", department: "Client Audits", status: "open", shownStatus: "expired" });
  });

  it("carries a drafted question: the expert's answer lands on the question under their name, once", () => {
    const { db, rfp, answer, dani } = seed();
    const q = db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: answer.requirement_id, domain: "security", sme_person_id: dani.person_id, subject: "MFA coverage", body: "Is MFA enforced for service accounts?", status: "awaiting_response" })
      .returning()
      .get();
    const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    if (!link.ok) throw new Error(link.message);
    expect(link.request).toMatchObject({ rfp_id: rfp.rfp_id, sme_question_id: q.sme_question_id, version: null });

    expect(recordExpertAnswer(db, { token: link.token, answer_text: "  ", now: T0 })).toMatchObject({ ok: false });
    const done = recordExpertAnswer(db, { token: link.token, answer_text: "Yes, through vaulted credentials.", now: T0 });
    expect(done).toMatchObject({ ok: true, message: "Thanks, Dani. Your answer is recorded." });
    const after = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, q.sme_question_id)).get()!;
    expect(after).toMatchObject({ status: "answered", answer_text: "Yes, through vaulted credentials." });
    const answered = db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.answered")).get()!;
    expect(answered.actor_id).toBe(dani.person_id);
    expect(recordExpertAnswer(db, { token: link.token, answer_text: "Again", now: T0 })).toMatchObject({ ok: false });
    // An answer-review link never takes a free-text answer.
    const review = createReviewRequest(db, { target_type: "response_item", target_id: answer.response_item_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    if (!review.ok) throw new Error(review.message);
    expect(recordExpertAnswer(db, { token: review.token, answer_text: "Hi", now: T0 })).toMatchObject({ ok: false });
  });

  it("tells the expert the question was reworded after their link was made, not before", () => {
    const { db, rfp, answer, dani } = seed();
    const q = db
      .insert(sme_questions)
      .values({ rfp_id: rfp.rfp_id, requirement_id: answer.requirement_id, domain: "security", sme_person_id: dani.person_id, subject: "MFA coverage", body: "Is MFA enforced?", status: "awaiting_response" })
      .returning()
      .get();
    // Reworded before the link exists: the expert only ever sees these words.
    expect(setQuestionWords(db, { sme_question_id: q.sme_question_id, body: "Is MFA enforced for admins?", actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: true });
    const later = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: new Date(Date.now() + 60_000) });
    if (!later.ok) throw new Error(later.message);
    expect(expertQuestionFor(db, later.request).question?.updated_at).toBeNull();

    const link = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", now: T0 });
    if (!link.ok) throw new Error(link.message);
    expect(setQuestionWords(db, { sme_question_id: q.sme_question_id, body: "Is MFA enforced for admins and service accounts?", actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: true });
    const shown = expertQuestionFor(db, link.request).question!;
    expect(shown.body).toBe("Is MFA enforced for admins and service accounts?");
    expect(shown.updated_at).toEqual(expect.any(String));
  });
});

describe("an expert's link on a closed RFP records nothing more (D-612)", () => {
  it("reads closed while the RFP is closed, refuses the review, and opens again when the RFP is reopened", () => {
    const { db, rfp, make } = seed();
    const { token } = make();
    db.update(rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(resolveReviewLink(db, token, days(1)).state).toBe("closed");
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) })).toEqual({ ok: false, message: "This RFP is closed, so nothing more is needed here. Thank you." });
    expect(db.select().from(review_requests).get()!.status).toBe("open");
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(resolveReviewLink(db, token, days(1)).state).toBe("open");
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) }).ok).toBe(true);
  });

  it("a link already done still reads done after the RFP closes", () => {
    const { db, rfp, make } = seed();
    const { token } = make();
    expect(recordReview(db, { token, action: "approve_accurate", now: days(1) }).ok).toBe(true);
    db.update(rfp_opportunities).set({ lifecycle_state: "won_closed" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(resolveReviewLink(db, token, days(2)).state).toBe("completed");
  });
});
