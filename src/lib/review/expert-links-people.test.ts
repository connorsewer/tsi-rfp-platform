import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { acceptInvite, invite, signOut } from "@/lib/auth/accounts";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_desks, expert_pages, people, requirements, review_requests, rfp_opportunities, sme_questions } from "@/lib/domain/schema";
import { makeExpertRequest } from "./expert-desk";
import { remakePage, stopPage } from "./expert-page";
import { expertLinkRows } from "./expert-links";
import { pageSections } from "./expert-page-view";
import { lockedFor } from "./link-guard";
import { createReviewRequest, entryRef } from "./review-links";

const now = new Date();
const later = (n: number) => new Date(now.getTime() + n * 24 * 60 * 60 * 1000);

function seed() {
  const db: Db = openDb(":memory:");
  const ucla = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health", issuer_name: "UCLA", line_of_business: "HCRCM", submission_deadline: later(10).toISOString() }).returning().get();
  const fau = db.insert(rfp_opportunities).values({ rfp_name: "Florida Atlantic", issuer_name: "FAU", line_of_business: "OTHER", submission_deadline: later(4).toISOString() }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT", email: "mike@tsi.example" }).returning().get();
  const lisa = db.insert(people).values({ name: "Lisa Reese", department: "Compliance" }).returning().get();
  const neil = db.insert(people).values({ name: "Neil Carter", email: "neil@tsi.example" }).returning().get();
  const send = (rfp_id: string, who: string, subject: string, at = now) => {
    const req = db.insert(requirements).values({ rfp_id, requirement_text: subject, normalized_requirement: subject, category: "security", source_label: "4.1" }).returning().get();
    const q = db
      .insert(sme_questions)
      .values({ rfp_id, requirement_id: req.requirement_id, domain: "information_security", sme_person_id: who, subject, body: "Body", status: "awaiting_response", dispatch_approved_at: at.toISOString(), dispatch_approved_by: "nikki.parker", due_at: later(3).toISOString() })
      .returning()
      .get();
    const r = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: who, requested_by: "nikki.parker", due_at: q.due_at, now: at });
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  const sessionFor = (person_id: string, email: string) => {
    const made = invite(db, { person_id, role: "writer", actor_id: "nikki.parker", email });
    const done = acceptInvite(db, { token: made.token!, password: "a long enough password 2026" });
    if (!done.session) throw new Error(done.message);
    return done.session;
  };
  return { db, ucla, fau, mike, lisa, neil, send, sessionFor };
}

describe("a Signet person on someone else's link (D-341)", () => {
  it("locks the link for a signed-in person it does not name, and only then", () => {
    const { db, ucla, mike, neil, send, sessionFor } = seed();
    const made = send(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    const token = made.token!;
    const review = db.select().from(review_requests).get()!;
    expect(lockedFor(db, token, undefined)).toBeNull();
    const neils = sessionFor(neil.person_id, "neil@tsi.example");
    const locked = lockedFor(db, token, neils);
    expect(locked).toEqual({ text: "This link is for Mike Morris. You are signed in to Signet as Neil, so you cannot answer here.", person_id: mike.person_id });
    // An entry opened from the link names the same person.
    expect(lockedFor(db, entryRef(token, review.review_id), neils)?.person_id).toBe(mike.person_id);
    // An expert inside TSI with an account answers on their own link.
    expect(lockedFor(db, token, sessionFor(mike.person_id, "mike@tsi.example"))).toBeNull();
    // The person's link across RFPs, and an item's own link, name the same person.
    const across = remakePage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    if (!across.ok) throw new Error(across.message);
    expect(lockedFor(db, across.token, neils)?.person_id).toBe(mike.person_id);
    const own = createReviewRequest(db, { target_type: "sme_question", target_id: review.target_id, reviewer_person_id: mike.person_id, requested_by: "nikki.parker" });
    if (!own.ok) throw new Error(own.message);
    expect(lockedFor(db, own.token, neils)?.person_id).toBe(mike.person_id);
    // A session that ended never locks anything.
    signOut(db, neils);
    expect(lockedFor(db, token, neils)).toBeNull();
  });
});

describe("People › Expert links (D-341)", () => {
  it("lists every expert, the ones that need a new link first", () => {
    const { db, ucla, fau, mike, lisa, send } = seed();
    send(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    send(fau.rfp_id, mike.person_id, "SOC 2 within 12 months?");
    send(ucla.rfp_id, lisa.person_id, "Article 8?");
    stopPage(db, { person_id: lisa.person_id, actor_id: "nikki.parker" });
    const rows = expertLinkRows(db);
    expect(rows.map((r) => [r.name, r.state, r.waiting, r.rfps, r.needs_link])).toEqual([
      ["Lisa Reese", "stopped", 1, 1, true],
      ["Mike Morris", "open", 2, 2, false],
    ]);
    remakePage(db, { person_id: lisa.person_id, actor_id: "nikki.parker" });
    expect(expertLinkRows(db).find((r) => r.name === "Lisa Reese")).toMatchObject({ state: "open", needs_link: false });
  });

  it("asks for a new link when an older RFP link opens another RFP only", () => {
    const { db, ucla, fau, mike, send } = seed();
    send(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    send(fau.rfp_id, mike.person_id, "SOC 2 within 12 months?");
    // The link across RFPs expired; an RFP link from before still opens UCLA's items, and only those.
    db.update(expert_pages).set({ expires_at: later(-1).toISOString() }).run();
    db.update(expert_desks).set({ status: "revoked" }).where(eq(expert_desks.rfp_id, fau.rfp_id)).run();
    db.update(expert_desks).set({ expires_at: later(5).toISOString() }).where(eq(expert_desks.rfp_id, ucla.rfp_id)).run();
    expect(expertLinkRows(db)[0]).toMatchObject({ state: "lapsed", rfp_links: 1, waiting: 2, needs_link: true });
    // With FAU's item answered, everything waiting is on UCLA, which the older link opens.
    db.update(review_requests).set({ status: "completed", completed_at: now.toISOString() }).where(eq(review_requests.rfp_id, fau.rfp_id)).run();
    expect(expertLinkRows(db)[0]).toMatchObject({ waiting: 1, needs_link: false });
  });

  it("shows the page inside Signet with no link, even after the link stopped", () => {
    const { db, ucla, mike, send } = seed();
    send(ucla.rfp_id, mike.person_id, "Encryption at rest?");
    stopPage(db, { person_id: mike.person_id, actor_id: "nikki.parker" });
    const base = `/people/${mike.person_id}/expert-page`;
    const [section] = pageSections(db, { person_id: mike.person_id }, "", now, { base });
    expect(section.name).toBe("UCLA Health");
    expect(section.todo).toHaveLength(1);
    expect(section.todo[0].link.state).toBe("open");
    expect(section.todo[0].path).toBe(`${base}?entry=${section.todo[0].link.state !== "unknown" && section.todo[0].link.request.review_id}`);
    expect(db.select().from(review_requests).where(eq(review_requests.reviewer_person_id, mike.person_id)).get()!.status).toBe("open");
  });
});
