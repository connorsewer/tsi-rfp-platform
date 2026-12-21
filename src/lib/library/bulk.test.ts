import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { searchContent } from "@/lib/retrieve/search";
import { bulkAssignOwner, bulkRetag, bulkSetReviewDate, bulkTrustDecision, keeperBatch, undoBulkChange, undoId } from "./bulk";
import { assignContentOwner } from "./owner";

const NIKKI = "nikki.parker";

function seed() {
  const db: Db = openDb(":memory:");
  const add = (title: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) =>
    db
      .insert(S.content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: `${title} answer.`, content_hash: title, origin: "responsive_export", domain_tags: ["information_security"], ...extra })
      .returning()
      .get().content_item_id;
  const a = add("MFA");
  const b = add("Encryption at rest", { domain_tags: ["information_security", "compliance"] });
  const c = add("Headcount", { domain_tags: [], metadata: { refine: { conflicts_with: [{ id: "x", probability: 0.9 }] } } });
  const dani = db.insert(S.people).values({ name: "Danielle Smathers" }).returning().get().person_id;
  return { db, a, b, c, dani };
}

const item = (db: Db, id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;
const eventsOf = (db: Db, type: string) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type as never)).all();

describe("bulk owner", () => {
  it("assigns every entry, one event each under one batch, and skips those that already have the owner", () => {
    const { db, a, b, c, dani } = seed();
    assignContentOwner(db, { content_item_id: a, owner_id: dani, actor_id: NIKKI });
    const r = bulkAssignOwner(db, { ids: [a, b, c, c], owner_id: dani, actor_id: NIKKI, reason: "Owns security" });
    expect(r).toMatchObject({ ok: true, changed: 2, skipped: 1 });
    expect(r.ok && r.message).toBe("Danielle Smathers is the expert on 2 entries. 1 entry already had that expert.");
    const events = eventsOf(db, "content.owner_assigned").filter((e) => r.ok && e.correlation_id === r.batch_id);
    expect(events.map((e) => e.related_object_id).sort()).toEqual([b, c].sort());
    expect(events[0]).toMatchObject({ actor_id: NIKKI, reason: "Owns security", new_state: dani });
  });

  it("refuses an unknown person and writes nothing", () => {
    const { db, a } = seed();
    expect(bulkAssignOwner(db, { ids: [a], owner_id: "nobody", actor_id: NIKKI }).ok).toBe(false);
    expect(eventsOf(db, "content.owner_assigned")).toHaveLength(0);
  });
});

describe("bulk retag", () => {
  it("adds and removes topics, marks them as set in the app, and search finds the new tag", () => {
    const { db, a, b } = seed();
    const r = bulkRetag(db, { ids: [a, b], field: "topic", add: ["pricing"], remove: ["compliance"], actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 2 });
    expect(item(db, a).domain_tags).toEqual(["information_security", "pricing"]);
    expect(item(db, b).domain_tags).toEqual(["information_security", "pricing"]);
    expect(item(db, b).metadata).toMatchObject({ set_in_app: { domain_tags: { by: NIKKI } } });
    const [e] = eventsOf(db, "content.retagged").filter((x) => x.related_object_id === b);
    expect(e.metadata).toMatchObject({ field: "domain_tags", before: ["information_security", "compliance"], after: ["information_security", "pricing"] });
    expect(searchContent(db, { query: "pricing", limit: 10 }).map((h) => h.content_item_id)).toEqual(expect.arrayContaining([a, b]));
  });

  it("refuses values outside the lists and a change that changes nothing", () => {
    const { db, a } = seed();
    expect(bulkRetag(db, { ids: [a], field: "lob", add: ["MORTGAGE"], actor_id: NIKKI }).ok).toBe(false);
    expect(bulkRetag(db, { ids: [a], field: "topic", add: ["information_security"], actor_id: NIKKI })).toMatchObject({ ok: false, message: /already/ });
    expect(eventsOf(db, "content.retagged")).toHaveLength(0);
  });
});

describe("bulk review date", () => {
  it("sets the next review date at noon UTC and clears it", () => {
    const { db, a, b } = seed();
    expect(bulkSetReviewDate(db, { ids: [a, b], date: "2027-01-31", actor_id: NIKKI })).toMatchObject({ ok: true, changed: 2 });
    expect(item(db, a).next_review_due_at).toBe("2027-01-31T12:00:00.000Z");
    expect(bulkSetReviewDate(db, { ids: [a], date: null, actor_id: NIKKI })).toMatchObject({ ok: true, changed: 1 });
    expect(item(db, a).next_review_due_at).toBeNull();
    expect(bulkSetReviewDate(db, { ids: [a], date: "31/01/2027", actor_id: NIKKI }).ok).toBe(false);
  });
});

describe("bulk trust decision", () => {
  it("writes one ledger row per entry under the person, and holds flagged entries back from approval", () => {
    const { db, a, b, c } = seed();
    const r = bulkTrustDecision(db, { ids: [a, b, c], choice: "approve_trusted", note: "Checked with Danielle", actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 2, skipped: 1 });
    expect(r.ok && r.held).toEqual([{ id: c, title: "Headcount", why: "may contradict another entry" }]);
    expect(item(db, a)).toMatchObject({ trust_status: "approved_trusted", approver_id: NIKKI });
    expect(item(db, c).trust_status).toBe("imported_unreviewed");
    const ledger = db.select().from(S.verification_ledger).all();
    expect(ledger.map((l) => [l.content_item_id, l.actor_id, l.note]).sort()).toEqual([[a, NIKKI, "Checked with Danielle"], [b, NIKKI, "Checked with Danielle"]].sort());
  });

  it("retires with or without a note (D-632), and caps approvals at the policy limit", () => {
    const { db, a, b } = seed();
    expect(bulkTrustDecision(db, { ids: [a], choice: "archive", actor_id: NIKKI })).toMatchObject({ ok: true, changed: 1 });
    expect(bulkTrustDecision(db, { ids: [a, b], choice: "archive", note: "Old product", actor_id: NIKKI })).toMatchObject({ ok: true, changed: 1 });
    expect(item(db, a).trust_status).toBe("archived");
    const many = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect(bulkTrustDecision(db, { ids: many, choice: "approve_trusted", note: "Checked", actor_id: NIKKI })).toMatchObject({ ok: false, message: /up to 100/ });
  });
});

describe("undo a bulk change", () => {
  it("puts owner, tags and date back, keeps later changes, and runs once", () => {
    const { db, a, b, dani } = seed();
    const tags = bulkRetag(db, { ids: [a, b], field: "topic", add: ["pricing"], actor_id: NIKKI });
    if (!tags.ok) throw new Error(tags.message);
    // Someone changes b again before the undo.
    bulkRetag(db, { ids: [b], field: "topic", add: ["legal"], actor_id: NIKKI });
    const u = undoBulkChange(db, { batch_id: tags.batch_id, actor_id: NIKKI, may_edit: true });
    expect(u).toMatchObject({ ok: true, changed: 1, skipped: 1 });
    expect(item(db, a).domain_tags).toEqual(["information_security"]);
    expect(item(db, b).domain_tags).toEqual(["information_security", "compliance", "pricing", "legal"]);
    expect(undoBulkChange(db, { batch_id: tags.batch_id, actor_id: NIKKI, may_edit: true })).toMatchObject({ ok: false, message: /already/ });

    const owner = bulkAssignOwner(db, { ids: [a], owner_id: dani, actor_id: NIKKI });
    const date = bulkSetReviewDate(db, { ids: [a], date: "2027-03-01", actor_id: NIKKI });
    if (!owner.ok || !date.ok) throw new Error("setup");
    expect(undoBulkChange(db, { batch_id: owner.batch_id, actor_id: NIKKI, may_edit: true }).ok).toBe(true);
    expect(undoBulkChange(db, { batch_id: date.batch_id, actor_id: NIKKI, may_edit: true }).ok).toBe(true);
    expect(item(db, a)).toMatchObject({ owner_id: null, next_review_due_at: null });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, undoId(owner.batch_id))).all()[0]).toMatchObject({ reason: "Undid a change just made", metadata: { undo_of: owner.batch_id } });
  });

  it("lets anyone signed in undo a batch of experts or dates, and keeps topics and trust decisions an editor's (D-554)", () => {
    const { db, a, b, dani } = seed();
    const owner = bulkAssignOwner(db, { ids: [a, b], owner_id: dani, actor_id: NIKKI });
    const date = bulkSetReviewDate(db, { ids: [a], date: "2027-03-01", actor_id: NIKKI });
    const tags = bulkRetag(db, { ids: [a], field: "topic", add: ["pricing"], actor_id: NIKKI });
    if (!owner.ok || !date.ok || !tags.ok) throw new Error("setup");
    expect(keeperBatch(db, owner.batch_id)).toBe(true);
    expect(undoBulkChange(db, { batch_id: owner.batch_id, actor_id: NIKKI, may_edit: false })).toMatchObject({ ok: true, changed: 2 });
    expect(undoBulkChange(db, { batch_id: date.batch_id, actor_id: NIKKI, may_edit: false }).ok).toBe(true);
    expect(undoBulkChange(db, { batch_id: tags.batch_id, actor_id: NIKKI, may_edit: false })).toMatchObject({ ok: false, message: /Only an editor/ });
    expect(item(db, a).domain_tags).toContain("pricing");
    expect(undoBulkChange(db, { batch_id: tags.batch_id, actor_id: NIKKI, may_edit: true }).ok).toBe(true);
  });
});

describe("bulk send for review", () => {
  it("makes one packet link whose entries each open their own review, and refuses more than a link carries", async () => {
    const { createReviewPacket, packetChildToken, packetEntries, PACKET_MAX } = await import("./recheck-packets");
    const { db, a, b, dani } = seed();
    const r = createReviewPacket(db, { content_item_ids: [a, b], reviewer_person_id: dani, requested_by: NIKKI, ask: (i, n) => `Check these. It is ${i} of ${n} in this review.` });
    if (!r.ok) throw new Error(r.message);
    const list = packetEntries(db, r.token);
    expect(list.map((e) => [e.index, e.title])).toEqual([
      [1, "MFA"],
      [2, "Encryption at rest"],
    ]);
    expect(list[1].link.state === "open" && list[1].link.request.requested_action).toBe("Check these. It is 2 of 2 in this review.");
    // D-125: each entry's link is derived from the packet, but holds nothing of it or of its sibling.
    expect(list.map((e) => e.token)).toEqual([packetChildToken(r.token, 1), packetChildToken(r.token, 2)]);
    expect(list.every((e) => !e.token.includes(r.token) && !e.token.includes("."))).toBe(true);
    expect(packetEntries(db, list[0].token)).toEqual([]);
    const tooMany = Array.from({ length: PACKET_MAX + 1 }, () => a).map((_, i) => `${a}-${i}`);
    expect(createReviewPacket(db, { content_item_ids: tooMany, reviewer_person_id: dani, requested_by: NIKKI, ask: () => "x" })).toMatchObject({ ok: false, message: /up to 50/ });
  });
});

describe("undo a trust decision", () => {
  it("writes a reversing ledger row and puts back the status, reviewer and dates it replaced", () => {
    const { db, a, b } = seed();
    const r = bulkTrustDecision(db, { ids: [a, b], choice: "approve_trusted", note: "Checked with Danielle", actor_id: NIKKI });
    if (!r.ok) throw new Error(r.message);
    expect(item(db, a).next_review_due_at).not.toBeNull();
    expect(undoBulkChange(db, { batch_id: r.batch_id, actor_id: NIKKI, may_edit: true })).toMatchObject({ ok: true, changed: 2 });
    expect(item(db, a)).toMatchObject({ trust_status: "imported_unreviewed", approver_id: null, last_reviewed_at: null, next_review_due_at: null });
    const ledger = db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, a)).all();
    expect(ledger.map((l) => [l.from_trust_status, l.to_trust_status])).toEqual([
      ["imported_unreviewed", "approved_trusted"],
      ["approved_trusted", "imported_unreviewed"],
    ]);
  });

  it("the review page's single decision is not held back by a check", () => {
    const { db, c } = seed();
    expect(bulkTrustDecision(db, { ids: [c], choice: "approve_trusted", note: "Read on the review page", actor_id: NIKKI, hold: false })).toMatchObject({ ok: true, changed: 1 });
  });
});
