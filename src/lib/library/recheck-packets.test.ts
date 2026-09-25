import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordReview, resolveReviewLink } from "@/lib/review/review-links";
import { approveResponse } from "@/lib/review/states";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { openActs } from "@/lib/today/acts";
import { editContentItem } from "./edit";
import { hashToken } from "@/lib/review/review-links";
import { createRecheckPacket, packetChildToken, packetEntries, packetEntryPath, packetsToSend } from "./recheck-packets";
import { rechecksDue } from "./review-cadence";
import { sourceChanges } from "./source-changes";

const NOW = new Date("2026-09-23T15:00:00Z");
const NIKKI = "nikki.parker";

function item(db: Db, title: string, over: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "fact", content_text_or_reference: `${title} text`, content_hash: title, origin: "kb_wiki", trust_status: "approved_trusted", ...over })
    .returning()
    .get();
}

function seed() {
  const db = openDb(":memory:");
  const shivam = db.insert(S.people).values({ name: "Shivam Raykhere" }).returning().get();
  const dani = db.insert(S.people).values({ name: "Dani Smathers" }).returning().get();
  const rates = item(db, "Rates", { domain_tags: ["pricing"], owner_id: shivam.person_id, last_reviewed_at: "2026-03-01T00:00:00.000Z" });
  const fees = item(db, "Fees", { domain_tags: ["pricing"], owner_id: shivam.person_id, last_reviewed_at: "2026-03-05T00:00:00.000Z" });
  const soc = item(db, "SOC 2", { domain_tags: ["information_security"], owner_id: dani.person_id, last_reviewed_at: "2026-03-01T00:00:00.000Z" });
  item(db, "History", { domain_tags: ["company_information"], owner_id: dani.person_id, last_reviewed_at: "2026-09-01T00:00:00.000Z" });
  return { db, shivam, dani, rates, fees, soc };
}

describe("recheck packets", () => {
  it("groups what's due by owner, one link each, and leaves out what's already on a link", () => {
    const { db, shivam, dani } = seed();
    expect(packetsToSend(db, NOW).map((p) => [p.owner_name, p.items.map((i) => i.title)])).toEqual([
      ["Shivam Raykhere", ["Rates", "Fees"]],
      ["Dani Smathers", ["SOC 2"]],
    ]);

    const r = createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW });
    if (!r.ok) throw new Error(r.message);
    expect(r.count).toBe(2);
    expect(resolveReviewLink(db, r.token, NOW).state).toBe("unknown");
    expect(packetEntries(db, r.token, NOW).map((e) => [e.index, e.title, e.link.state])).toEqual([
      [1, "Rates", "open"],
      [2, "Fees", "open"],
    ]);
    expect(packetEntryPath(r.token, 2)).toBe(`/r/${r.token}?entry=2`);
    expect(packetsToSend(db, NOW).map((p) => p.owner_id)).toEqual([dani.person_id]);
    expect(createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW }).ok).toBe(false);
  });

  it("an entry's own token reveals nothing about the packet or its other entries (D-125)", () => {
    const { db, shivam } = seed();
    const r = createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW });
    if (!r.ok) throw new Error(r.message);
    const [one, two] = packetEntries(db, r.token, NOW);
    for (const e of [one, two]) {
      expect(e.token).not.toContain(r.token);
      expect(e.token).not.toContain(".");
      expect(e.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(resolveReviewLink(db, e.token, NOW).state).toBe("open");
    }
    // Neither the old suffix trick nor treating a child as a packet reaches a sibling.
    expect(resolveReviewLink(db, `${one.token.slice(0, -2)}.2`, NOW).state).toBe("unknown");
    expect(packetEntries(db, one.token, NOW)).toEqual([]);
    expect(resolveReviewLink(db, packetChildToken(one.token, 2), NOW).state).toBe("unknown");
    expect(two.token).not.toBe(packetChildToken(one.token, 1));
    // The legacy form of the packet's own entries doesn't open anything either.
    expect(resolveReviewLink(db, `${r.token}.1`, NOW).state).toBe("unknown");
  });

  it("links made with the old `<packet>.<i>` tokens keep working, through the packet and on their own", () => {
    const { db, shivam } = seed();
    const r = createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW });
    if (!r.ok) throw new Error(r.message);
    // Re-key the rows the way a pre-D-125 packet was stored.
    for (const i of [1, 2]) db.update(S.review_requests).set({ token_hash: hashToken(`${r.token}.${i}`) }).where(eq(S.review_requests.token_hash, hashToken(packetChildToken(r.token, i)))).run();
    const list = packetEntries(db, r.token, NOW);
    expect(list.map((e) => [e.index, e.title, e.token])).toEqual([
      [1, "Rates", `${r.token}.1`],
      [2, "Fees", `${r.token}.2`],
    ]);
    expect(resolveReviewLink(db, `${r.token}.2`, NOW).state).toBe("open");
    expect(recordReview(db, { token: `${r.token}.1`, action: "approve_accurate", now: NOW }).ok).toBe(true);
    expect(packetEntries(db, r.token, NOW).map((e) => e.link.state)).toEqual(["completed", "open"]);
  });

  it("an owner's approval through the packet is the recheck: the date moves on, trust stays", () => {
    const { db, shivam, rates } = seed();
    const r = createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW });
    if (!r.ok) throw new Error(r.message);
    const done = recordReview(db, { token: packetChildToken(r.token, 1), action: "approve_accurate", now: NOW });
    expect(done.ok).toBe(true);

    const after = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, rates.content_item_id)).get()!;
    expect(after).toMatchObject({ trust_status: "approved_trusted", next_review_due_at: "2027-03-23T15:00:00.000Z" });
    expect(rechecksDue(db, NOW).map((i) => i.title)).toEqual(["SOC 2", "Fees"]);
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "content.rechecked")).get()!;
    expect(ev).toMatchObject({ actor_id: shivam.person_id, related_object_id: rates.content_item_id, new_state: "2027-03-23T15:00:00.000Z" });
    expect(packetEntries(db, r.token, NOW).map((e) => e.link.state)).toEqual(["completed", "open"]);
  });

  it("an edit through the packet is a new version that goes back to review, with no new date", () => {
    const { db, shivam, fees } = seed();
    const r = createRecheckPacket(db, { owner_id: shivam.person_id, requested_by: NIKKI, now: NOW });
    if (!r.ok) throw new Error(r.message);
    const done = recordReview(db, { token: packetChildToken(r.token, 2), action: "edit_and_approve", edited_text: "Fees are now 20%.", reason: "Fee schedule changed in July.", now: NOW });
    expect(done.ok).toBe(true);
    const after = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, fees.content_item_id)).get()!;
    expect(after.trust_status).not.toBe("approved_trusted");
    expect(after.next_review_due_at).toBeNull();
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "content.rechecked")).all()).toEqual([]);
  });
});

describe("changed library text", () => {
  function withAnswer() {
    const s = seed();
    const rfp = s.db.insert(S.rfp_opportunities).values({ rfp_name: "Live RFP", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const q = s.db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Rates?", normalized_requirement: "rates", category: "pricing", kind: "question", ordinal: 0, source_label: "4.01", proposed_domain_owner_id: s.shivam.person_id }).returning().get();
    const answer = s.db
      .insert(S.response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "18%.", status: "owner_review", source_content_item_ids: [s.rates.content_item_id], created_at: "2026-09-01T00:00:00.000Z" })
      .returning()
      .get();
    return { ...s, rfp, q, answer };
  }

  it("flags open answers whose cited entry a person changed after they were written, in Write and in one Today act", () => {
    const { db, rfp, rates, answer } = withAnswer();
    expect(sourceChanges(db)).toEqual([]);
    const edit = editContentItem(db, { content_item_id: rates.content_item_id, body: "Rates are 20% from October.", actor_id: NIKKI });
    expect(edit.ok).toBe(true);
    expect(sourceChanges(db)).toMatchObject([{ rfp_id: rfp.rfp_id, label: "4.01", response_item_id: answer.response_item_id, title: "Rates", version: 2 }]);

    const acts = openActs(db, DEMO_ACTOR_ID, NOW).filter((a) => a.kind === "source_changed");
    expect(acts).toMatchObject([{ title: "Look again at 1 answer whose library text changed", formKind: "link", rfpId: rfp.rfp_id }]);

    // A settled RFP doesn't count.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(sourceChanges(db)).toEqual([]);
  });

  it("clears once someone approves the answer after the change", () => {
    const { db, rates, answer } = withAnswer();
    editContentItem(db, { content_item_id: rates.content_item_id, body: "Rates are 20% from October.", actor_id: NIKKI });
    expect(sourceChanges(db)).toHaveLength(1);
    const r = approveResponse(db, { response_item_id: answer.response_item_id, actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(sourceChanges(db)).toEqual([]);
  });
});
