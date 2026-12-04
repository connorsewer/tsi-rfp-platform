import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { people, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { createReviewRequest } from "./review-links";
import { markOverdue, recordAnswer, setQuestionDue } from "./sme";

// Noon Eastern on Sep 23.
const T0 = new Date("2026-09-23T16:00:00.000Z");
// End of Sep 30 on TSI's clock (EDT, UTC-4).
const SEP_30 = "2026-10-01T03:59:00.000Z";

function seed(status: "draft" | "pending_dispatch_approval" | "awaiting_response" | "answered" | "withdrawn" = "pending_dispatch_approval") {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
  const dani = db.insert(people).values({ name: "Danielle (Dani) Smathers", department: "Client Audits" }).returning().get();
  const q = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, domain: "security", sme_person_id: dani.person_id, subject: "MFA coverage", body: "Is MFA enforced?", status, due_at: "2026-09-26T16:00:00.000Z" })
    .returning()
    .get();
  return { db, q, dani };
}

const question = (db: Db, id: string) => db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()!;
const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();

describe("Expert question due date", () => {
  it("moves the due date before the link is made, to the end of the picked day", () => {
    const { db, q } = seed();
    const r = setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-30", actor_id: "nikki.parker", now: T0 });
    expect(r).toMatchObject({ ok: true, changed: true, links: [] });
    expect(question(db, q.sme_question_id)).toMatchObject({ due_at: SEP_30, status: "pending_dispatch_approval" });
    const [ev] = eventsOf(db, "sme_question.due_changed");
    expect(ev).toMatchObject({ actor_id: "nikki.parker", actor_type: "user", related_object_id: q.sme_question_id });
    expect(ev.metadata).toMatchObject({ previous_due_at: "2026-09-26T16:00:00.000Z", due_at: SEP_30, review_ids: [] });
    expect(setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-30", actor_id: "nikki.parker", now: T0 })).toMatchObject({ ok: true, changed: false });
    expect(eventsOf(db, "sme_question.due_changed")).toHaveLength(1);
  });

  it("carries the new date to the open link, and leaves a spent one and the expiry alone", () => {
    const { db, q, dani } = seed("awaiting_response");
    const spent = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", due_at: q.due_at, now: T0 });
    const open = createReviewRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: dani.person_id, requested_by: "nikki.parker", due_at: q.due_at, now: T0 });
    if (!spent.ok || !open.ok) throw new Error("link");
    db.update(review_requests).set({ status: "revoked" }).where(eq(review_requests.review_id, spent.request.review_id)).run();

    const r = setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-30", actor_id: "nikki.parker", now: T0 });
    if (!r.ok) throw new Error(r.error);
    expect(r.links).toEqual([{ review_id: open.request.review_id, expires_at: open.request.expires_at }]);
    const link = (id: string) => db.select().from(review_requests).where(eq(review_requests.review_id, id)).get()!;
    expect(link(open.request.review_id)).toMatchObject({ due_at: SEP_30, expires_at: open.request.expires_at });
    expect(link(spent.request.review_id).due_at).toBe("2026-09-26T16:00:00.000Z");
    expect(eventsOf(db, "sme_question.due_changed")[0].metadata).toMatchObject({ review_ids: [open.request.review_id] });
  });

  it("puts an overdue question back to waiting when the new day is ahead", () => {
    const { db, q } = seed("awaiting_response");
    markOverdue(db, new Date("2026-09-27T12:00:00Z"));
    expect(question(db, q.sme_question_id).status).toBe("overdue");
    setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-30", actor_id: "nikki.parker", now: new Date("2026-09-27T12:00:00Z") });
    expect(question(db, q.sme_question_id).status).toBe("awaiting_response");
    expect(eventsOf(db, "sme_question.due_changed")[0]).toMatchObject({ previous_state: "overdue", new_state: "awaiting_response" });
  });

  it("refuses a past day, a bad day, an answered question and a missing person", () => {
    const { db, q } = seed();
    expect(setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-22", actor_id: "nikki.parker", now: T0 })).toEqual({ ok: false, error: "Pick today or a later day." });
    expect(setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-23", actor_id: "nikki.parker", now: T0 }).ok).toBe(true);
    expect(setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "Friday", actor_id: "nikki.parker", now: T0 })).toEqual({ ok: false, error: "Choose a due date." });
    expect(setQuestionDue(db, { sme_question_id: q.sme_question_id, due: "2026-09-30", actor_id: " ", now: T0 }).ok).toBe(false);
    const answered = seed("answered");
    expect(setQuestionDue(answered.db, { sme_question_id: answered.q.sme_question_id, due: "2026-09-30", actor_id: "nikki.parker", now: T0 })).toEqual({
      ok: false,
      error: "This question is answered, so it has no due date to move.",
    });
  });
});

describe("An expert question takes an answer only once it was asked (D-613)", () => {
  it("refuses an answer on a draft, a question waiting for approval, or a withdrawn one, and records nothing", () => {
    for (const status of ["draft", "pending_dispatch_approval", "withdrawn"] as const) {
      const { db, q, dani } = seed(status);
      const r = recordAnswer(db, { sme_question_id: q.sme_question_id, answer_text: "Yes, everywhere.", actor_id: dani.person_id });
      expect([status, r.ok]).toEqual([status, false]);
      expect(question(db, q.sme_question_id)).toMatchObject({ status, answer_text: null });
      expect(eventsOf(db, "sme_question.answered")).toEqual([]);
    }
  });

  it("records an answer on a question sent and waiting, and a later answer on one answered", () => {
    const { db, q, dani } = seed("awaiting_response");
    expect(recordAnswer(db, { sme_question_id: q.sme_question_id, answer_text: "Yes, everywhere.", actor_id: dani.person_id }).ok).toBe(true);
    expect(recordAnswer(db, { sme_question_id: q.sme_question_id, answer_text: "Yes, on every system.", actor_id: dani.person_id }).ok).toBe(true);
    expect(question(db, q.sme_question_id)).toMatchObject({ status: "answered", answer_text: "Yes, on every system." });
  });
});
