import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_desks, expert_documents, expert_pages, people, requirements, review_requests, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { makeExpertRequest } from "./expert-desk";
import { documentByLink } from "./expert-document-view";
import { expertLinkByToken, hasOpenPage, pageSummary, remakePage, stopPage } from "./expert-page";
import { pageSections } from "./expert-page-view";
import { entryRef, hashToken, resolveReviewLink } from "./review-links";

const T0 = new Date("2026-10-20T12:00:00.000Z");
const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60 * 1000);
const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "c-1" } as Principal;

function seed() {
  const db: Db = openDb(":memory:");
  const ucla = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health", issuer_name: "UCLA", line_of_business: "HCRCM", submission_deadline: days(10).toISOString() }).returning().get();
  const fau = db.insert(rfp_opportunities).values({ rfp_name: "Florida Atlantic", issuer_name: "FAU", line_of_business: "OTHER", submission_deadline: days(4).toISOString() }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT" }).returning().get();
  const lisa = db.insert(people).values({ name: "Lisa Reese", department: "Compliance" }).returning().get();
  const question = (rfp_id: string, who: string, subject: string, due = days(3)) => {
    const req = db.insert(requirements).values({ rfp_id, requirement_text: subject, normalized_requirement: subject, category: "security", source_label: "4.1" }).returning().get();
    return db
      .insert(sme_questions)
      .values({ rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: who, subject, body: "Body", status: "awaiting_response", dispatch_approved_at: T0.toISOString(), dispatch_approved_by: "nikki.parker", due_at: due.toISOString() })
      .returning()
      .get();
  };
  const send = (q: { sme_question_id: string; sme_person_id: string | null; due_at: string | null }, now = T0) => {
    const r = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: q.sme_person_id!, requested_by: "nikki.parker", due_at: q.due_at, now });
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  return { db, ucla, fau, mike, lisa, question, send };
}

const reviewOf = (db: Db, q: { sme_question_id: string }) => db.select().from(review_requests).where(eq(review_requests.target_id, q.sme_question_id)).get()!;

describe("one expert link across RFPs (D-273)", () => {
  it("gives a person one link for every RFP, and moves its expiry out as more arrives", () => {
    const { db, ucla, fau, mike, question, send } = seed();
    const first = send(question(ucla.rfp_id, mike.person_id, "Encryption at rest?"));
    const second = send(question(fau.rfp_id, mike.person_id, "SOC 2 within 12 months?"), days(5));
    expect(first.path).toMatch(/^\/r\//);
    expect(second.token).toBeNull();
    expect(second.page.page_id).toBe(first.page.page_id);
    expect(db.select().from(expert_pages).all()).toHaveLength(1);
    expect(second.expires_at).toBe(days(19).toISOString());
    expect(db.select().from(expert_pages).get()!.token_hash).toBe(hashToken(first.token!));
    // Each RFP keeps its own record.
    expect(db.select().from(expert_desks).all()).toHaveLength(2);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_page.created")).all();
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events[0])).not.toContain(first.token!);
  });

  it("lists RFPs with something waiting first, soonest due first, and drops what was done over 30 days ago", () => {
    const { db, ucla, fau, mike, question, send } = seed();
    const late = question(ucla.rfp_id, mike.person_id, "Encryption at rest?", days(8));
    const soon = question(fau.rfp_id, mike.person_id, "SOC 2 within 12 months?", days(2));
    const old = question(fau.rfp_id, mike.person_id, "Backups offsite?", days(1));
    const made = send(late);
    send(soon);
    send(old);
    db.update(review_requests).set({ status: "completed", completed_at: T0.toISOString() }).where(eq(review_requests.review_id, reviewOf(db, old).review_id)).run();
    const now = days(1);
    const sections = pageSections(db, made.page, made.token!, now);
    expect(sections.map((s) => s.name)).toEqual(["Florida Atlantic", "UCLA Health"]);
    expect(sections[0].todo.map((e) => e.title)).toEqual(["SOC 2 within 12 months?"]);
    expect(sections[0].done.map((e) => e.title)).toEqual(["Backups offsite?"]);
    // Done over 30 days ago, it is off the link; the waiting ones stay.
    db.update(review_requests).set({ completed_at: days(-31).toISOString() }).where(eq(review_requests.review_id, reviewOf(db, old).review_id)).run();
    const later = pageSections(db, made.page, made.token!, now);
    expect(later.flatMap((s) => s.done)).toHaveLength(0);
    expect(later.flatMap((s) => s.todo)).toHaveLength(2);
  });

  it("opens only the person's own items and documents, on any RFP", () => {
    const { db, ucla, fau, mike, lisa, question, send } = seed();
    const mine = send(question(ucla.rfp_id, mike.person_id, "Encryption at rest?"));
    const theirs = question(fau.rfp_id, lisa.person_id, "Article 8 notice?");
    send(theirs);
    expect(resolveReviewLink(db, entryRef(mine.token!, mine.request.review_id), T0).state).toBe("open");
    expect(resolveReviewLink(db, entryRef(mine.token!, reviewOf(db, theirs).review_id), T0).state).toBe("unknown");
    const doc = (person_id: string, rfp_id: string) =>
      db.insert(expert_documents).values({ rfp_id, person_id, title: "Security appendix", mode: "whole_file", created_by: "nikki.parker", created_at: T0.toISOString() }).returning().get();
    const his = doc(mike.person_id, fau.rfp_id);
    const hers = doc(lisa.person_id, fau.rfp_id);
    expect("doc" in documentByLink(db, mine.token!, his.expert_document_id, T0)).toBe(true);
    expect(documentByLink(db, mine.token!, hers.expert_document_id, T0)).toEqual({ message: "That document is not on this link." });
    // Past its expiry the link opens nothing.
    expect(resolveReviewLink(db, entryRef(mine.token!, mine.request.review_id), days(15)).state).toBe("expired");
  });

  it("keeps an RFP link made before it working, and lists that RFP's items on the person's link too", () => {
    const { db, ucla, mike, question, send } = seed();
    const q = question(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    const made = send(q);
    // An RFP link handed out before D-273: its token is the desk's.
    const desk = db.select().from(expert_desks).get()!;
    db.update(expert_desks).set({ token_hash: hashToken("d".repeat(43)) }).where(eq(expert_desks.desk_id, desk.desk_id)).run();
    expect(expertLinkByToken(db, "d".repeat(43))?.kind).toBe("desk");
    expect(resolveReviewLink(db, entryRef("d".repeat(43), made.request.review_id), T0).state).toBe("open");
    expect(pageSections(db, made.page, made.token!, T0).flatMap((s) => s.todo)).toHaveLength(1);
  });

  it("makes a new link that stops the earlier one and every older RFP link, and refuses when nothing waits", () => {
    const { db, ucla, mike, lisa, question, send } = seed();
    const made = send(question(ucla.rfp_id, mike.person_id, "Encryption at rest?"));
    const again = remakePage(db, { person_id: mike.person_id, actor_id: "nikki.parker", now: days(1) });
    if (!again.ok) throw new Error(again.message);
    expect(again.stopped_desks).toBe(1);
    expect(resolveReviewLink(db, entryRef(made.token!, made.request.review_id), days(1)).state).toBe("revoked");
    expect(resolveReviewLink(db, entryRef(again.token, made.request.review_id), days(1)).state).toBe("open");
    expect(remakePage(db, { person_id: lisa.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "Nothing is waiting for them, so they need no link." });
    // The next thing routed to him goes on the new link; no new link is shown.
    const next = send(question(ucla.rfp_id, mike.person_id, "MFA for vendors?"), days(2));
    expect(next.token).toBeNull();
    expect(next.page.page_id).toBe(again.page.page_id);
  });

  it("stops a link at once without withdrawing what was asked, and the next send makes a fresh one", () => {
    const { db, ucla, mike, question, send } = seed();
    const q = question(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    const made = send(q);
    expect(stopPage(db, { person_id: mike.person_id, actor_id: "nikki.parker", now: days(1) })).toEqual({ ok: true, stopped_desks: 1 });
    expect(resolveReviewLink(db, entryRef(made.token!, made.request.review_id), days(1)).state).toBe("revoked");
    expect(reviewOf(db, q).status).toBe("open");
    expect(hasOpenPage(db, mike.person_id, days(1))).toBe(false);
    expect(pageSummary(db, mike.person_id, days(1))).toMatchObject({ state: "none", waiting: 1, rfp_links: 0 });
    expect(stopPage(db, { person_id: mike.person_id, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "They have no expert link to stop." });
    const fresh = send(question(ucla.rfp_id, mike.person_id, "MFA for vendors?"), days(2));
    expect(fresh.path).toMatch(/^\/r\//);
    expect(fresh.replaced).toBe(false);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "expert_page.stopped")).all()).toHaveLength(1);
  });

  it("asked again for an item already out, replaces the person's link so the one who lost it gets a new one", () => {
    const { db, ucla, fau, mike, question, send } = seed();
    const q = question(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    const made = send(q);
    // An RFP link handed out before D-273, on another RFP: the re-send stops it too.
    const other = send(question(fau.rfp_id, mike.person_id, "SOC 2 within 12 months?"));
    const fauDesk = db.select().from(expert_desks).where(eq(expert_desks.rfp_id, fau.rfp_id)).get()!;
    db.update(expert_desks).set({ token_hash: hashToken("d".repeat(43)) }).where(eq(expert_desks.desk_id, fauDesk.desk_id)).run();
    expect(resolveReviewLink(db, entryRef("d".repeat(43), other.request.review_id), T0).state).toBe("open");
    const again = send(q, days(1));
    expect(again.path).toMatch(/^\/r\//);
    expect(again.replaced).toBe(true);
    expect(resolveReviewLink(db, entryRef(made.token!, made.request.review_id), days(1)).state).toBe("revoked");
    expect(resolveReviewLink(db, entryRef("d".repeat(43), other.request.review_id), days(1)).state).toBe("revoked");
    expect(resolveReviewLink(db, entryRef(again.token!, other.request.review_id), days(1)).state).toBe("open");
  });
});

describe("the People acts on a person's expert link", () => {
  const NEW = REGISTRY.expert_page_new as unknown as ActionDef;
  const STOP = REGISTRY.expert_page_stop as unknown as ActionDef;

  it("say what they do on the card, and show a new link once", async () => {
    const { db, ucla, mike, question, send } = seed();
    send(question(ucla.rfp_id, mike.person_id, "Encryption at rest?"));
    const ctx = { db, principal: NIKKI };
    expect(await NEW.preview!({ person_id: mike.person_id }, ctx)).toMatchObject({
      says: "Make a new expert link for Mike Morris, shown once to paste. Their earlier link stops working, for every RFP on it. It opens the 1 thing waiting for them.",
    });
    const made = await runAction(NEW, NIKKI, { person_id: mike.person_id }, { db });
    expect(made).toMatchObject({ ok: true, packets: [{ path: expect.stringMatching(/^\/r\//), reviewer: "Mike Morris" }] });
    expect(await STOP.preview!({ person_id: mike.person_id }, ctx)).toMatchObject({
      says: "Stop Mike Morris's expert link now, for every RFP. The 1 thing waiting for them stay asked; send them a new link to answer.",
    });
    expect(await runAction(STOP, NIKKI, { person_id: mike.person_id }, { db })).toMatchObject({ ok: true, message: "Mike Morris's expert link stopped. It no longer opens." });
    expect(await STOP.preview!({ person_id: mike.person_id }, ctx)).toMatchObject({ code: "invalid_input" });
  });
});
