import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { loadContentDetail, mustAlsoReview } from "./detail";
import { reviewTeams } from "./labels";
import { TRUST_CHOICES, TRUST_CHOICE_SPEC, conditionsFromNote, type TrustChoice } from "./trust-decision";
import { recordTrustDecisionCore } from "./trust-decision-record";

function seed() {
  const db = openDb(":memory:");
  const item = db
    .insert(S.content_items)
    .values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "We use MFA.", content_hash: "h", origin: "responsive_export", domain_tags: ["information_security"] })
    .returning()
    .get();
  return { db, id: item.content_item_id };
}

function counts(db: ReturnType<typeof openDb>, id: string) {
  return {
    ledger: db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, id)).all(),
    events: db.select().from(S.workflow_events).where(eq(S.workflow_events.related_object_id, id)).all(),
    item: db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!,
  };
}

const TEXT: Record<TrustChoice, { note?: string; conditions?: string }> = {
  approve_trusted: { note: "Checked against the contract" },
  approve_conditions: { conditions: "Canada only" },
  return_review: { note: "Numbers are from 2024" },
  reference_only: {},
  reject: { note: "Describes a retired product" },
};

describe("recordTrustDecisionCore", () => {
  it.each(TRUST_CHOICES)("%s writes one ledger row, one status change and one event", (choice) => {
    const { db, id } = seed();
    const result = recordTrustDecisionCore(db, { content_item_id: id, choice, actor_id: "nikki.parker", ...TEXT[choice] });
    expect(result.ok).toBe(true);
    const after = counts(db, id);
    const to = TRUST_CHOICE_SPEC[choice].to;
    expect(after.ledger).toHaveLength(1);
    expect(after.ledger[0]).toMatchObject({ from_trust_status: "imported_unreviewed", to_trust_status: to, actor_id: "nikki.parker" });
    expect(after.item.trust_status).toBe(to);
    expect(after.item.approver_id).toBe("nikki.parker");
    expect(after.item.last_reviewed_at).toBe(after.ledger[0].at);
    expect(after.events).toHaveLength(1);
    expect(after.events[0]).toMatchObject({ event_type: "content.trust_status_changed", previous_state: "imported_unreviewed", new_state: to, actor_type: "user", actor_id: "nikki.parker" });
  });

  it("retires an entry from its own page with a note, as bulk does", () => {
    const { db, id } = seed();
    expect(recordTrustDecisionCore(db, { content_item_id: id, choice: "archive", actor_id: "nikki.parker" })).toMatchObject({ ok: false, message: expect.stringMatching(/^Retire needs a note/) });
    expect(recordTrustDecisionCore(db, { content_item_id: id, choice: "archive", actor_id: "nikki.parker", note: "Product retired" })).toMatchObject({ ok: true, message: "Retired", to: "archived" });
    expect(counts(db, id).item.trust_status).toBe("archived");
  });

  it("keeps the conditions in the ledger note and the item page reads them back", () => {
    const { db, id } = seed();
    recordTrustDecisionCore(db, { content_item_id: id, choice: "approve_conditions", actor_id: "nikki.parker", note: "Checked with Neil", conditions: "Canada only" });
    const ledger = counts(db, id).ledger[0];
    expect(ledger.note).toBe("Checked with Neil\nConditions: Canada only");
    expect(conditionsFromNote(ledger.note)).toBe("Canada only");
    expect(loadContentDetail(db, id)?.conditions).toBe("Canada only");
  });

  it.each([
    ["an empty actor", { choice: "approve_trusted", actor_id: "  " }, /named person/],
    ["no choice", { choice: "", actor_id: "nikki.parker" }, /Choose a decision/],
    ["return to review without a note", { choice: "return_review", actor_id: "nikki.parker", note: " " }, /needs a note/],
    ["reject without a reason", { choice: "reject", actor_id: "nikki.parker" }, /needs a note/],
    // Promoting to trusted always takes a reason.
    ["approve as trusted without a reason", { choice: "approve_trusted", actor_id: "nikki.parker" }, /Approve as trusted needs a note/],
    ["conditions left empty", { choice: "approve_conditions", actor_id: "nikki.parker", note: "fine" }, /needs the conditions/],
  ])("refuses %s and writes nothing", (_name, input, message) => {
    const { db, id } = seed();
    const result = recordTrustDecisionCore(db, { content_item_id: id, ...input });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(message);
    const after = counts(db, id);
    expect(after.ledger).toHaveLength(0);
    expect(after.events).toHaveLength(0);
    expect(after.item.trust_status).toBe("imported_unreviewed");
  });

  it("refuses an unknown item", () => {
    const { db } = seed();
    const result = recordTrustDecisionCore(db, { content_item_id: "nope", choice: "approve_trusted", note: "Checked", actor_id: "nikki.parker" });
    expect(result).toEqual({ ok: false, message: "No library item with this id." });
  });
});

describe("loadContentDetail", () => {
  it("finds the RFPs whose frozen set holds the item and whether the answer cited it", () => {
    const { db, id } = seed();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Issuer" }).returning().get();
    const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Do you use MFA?", normalized_requirement: "mfa", category: "security", source_label: "4.01" }).returning().get();
    db.insert(S.retrieval_snapshots)
      .values({
        retrieval_snapshot_id: "snap",
        rfp_id: rfp.rfp_id,
        requirement_id: req.requirement_id,
        query: "mfa",
        source_set: [{ content_item_id: id, content_hash: "h", rank: 1, lexical_rank: 1, score: null, title: "MFA", trust_status: "imported_unreviewed", usage_count: 1 }],
      })
      .run();
    db.insert(S.response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "t", version: 2, retrieval_snapshot_id: "snap", claims: [{ claim_text: "a", source_ids: [id], support_class: "direct_source" }] })
      .run();
    db.insert(S.source_references).values({ source_object_type: "content_item", source_object_id: id, locator_type: "whole_document", locator_value: "all", captured_by: "t" }).run();
    const d = loadContentDetail(db, id)!;
    expect(d.usage).toHaveLength(1);
    expect(d.usage[0]).toMatchObject({ requirement_label: "4.01", cited: true, edited: true, rank: 1 });
    expect(d.sources).toHaveLength(1);
    expect(loadContentDetail(db, "missing")).toBeNull();
  });

  it("names the domains a controlled topic must also pass", () => {
    expect(mustAlsoReview(["information_security", "compliance", "attachments_and_certifications"])).toEqual(["Info security", "Compliance"]);
    expect(mustAlsoReview(["company_information"])).toEqual([]);
    // Said on a page as teams, so "Info security" doesn't read as the topic of that name.
    expect(reviewTeams(mustAlsoReview(["information_security"]))).toEqual(["Info security team"]);
  });
});
