import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, people, review_requests, verification_ledger } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { openVerdict, suggestionFor, verdictsFor, verdictsToConfirm } from "./expert-verdicts";
import { RECHECK_ASK } from "./recheck-packets";
import { teamViewer } from "@/lib/today/viewer";

function seed() {
  const db = openDb(":memory:");
  const maya = db.insert(people).values({ name: "Maya Chen" }).returning().get();
  const item = (title: string, trust = "review_needed") =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: title, content_hash: title, origin: "kb_wiki", trust_status: trust as "review_needed", version: 3 }).returning().get();
  let n = 0;
  const verdict = (target: string, action: string, at: string, extra: Partial<typeof review_requests.$inferInsert> = {}) =>
    db
      .insert(review_requests)
      .values({ token_hash: `t${n++}`, target_type: "content_item", target_id: target, version: 3, reviewer_person_id: maya.person_id, requested_by: DEMO_ACTOR_ID, expires_at: "2026-12-01T00:00:00Z", status: "completed", completed_at: at, action: action as "approve_accurate", ...extra })
      .run();
  return { db, item, verdict };
}

describe("expert verdicts from review links", () => {
  it("suggests the trust decision that matches what the expert did", () => {
    const base = { reviewer: "Maya Chen", reason: null, conditions: null, requested_domain: null, version: 3 };
    expect(suggestionFor({ ...base, action: "approve_with_conditions", conditions: "Only for US clients" })).toEqual({
      choice: "approve_conditions",
      note: "Maya Chen approved it with conditions through a review link (version 3).",
      conditions: "Only for US clients",
    });
    expect(suggestionFor({ ...base, action: "mark_unsupported", reason: "We stopped offering this" }).choice).toBe("reject");
    expect(suggestionFor({ ...base, action: "ask_other_domain", requested_domain: "information_security" }).note).toMatch(/Asked for information security\.$/);
  });

  it("stays open on the entry until a trust decision follows it", () => {
    const { db, item, verdict } = seed();
    const a = item("Encryption at rest");
    verdict(a.content_item_id, "approve_with_conditions", "2026-09-20T00:00:00Z", { conditions: "Only for US clients" });
    expect(openVerdict(verdictsFor(db, a.content_item_id))).toMatchObject({ reviewer: "Maya Chen", action: "approve_with_conditions", settled: false });
    expect(verdictsToConfirm(db).map((v) => v.title)).toEqual(["Encryption at rest"]);

    db.insert(verification_ledger).values({ content_item_id: a.content_item_id, from_trust_status: "review_needed", to_trust_status: "approved_with_conditions", actor_id: DEMO_ACTOR_ID, at: "2026-09-21T00:00:00Z" }).run();
    expect(openVerdict(verdictsFor(db, a.content_item_id))).toBeNull();
    expect(verdictsToConfirm(db)).toEqual([]);
  });

  it("stays open when only Signet moved the entry after it (D-613: an import's ledger row is not a decision)", () => {
    const { db, item, verdict } = seed();
    const a = item("Disaster recovery plan", "imported_unreviewed");
    verdict(a.content_item_id, "approve_accurate", "2026-09-20T00:00:00Z");
    db.insert(verification_ledger).values({ content_item_id: a.content_item_id, from_trust_status: "imported_unreviewed", to_trust_status: "stale", actor_id: "retrieve.importDocuments", at: "2026-09-21T00:00:00Z" }).run();
    expect(openVerdict(verdictsFor(db, a.content_item_id))).toMatchObject({ reviewer: "Maya Chen", settled: false });
    expect(verdictsToConfirm(db).map((v) => v.title)).toEqual(["Disaster recovery plan"]);
  });

  it("leaves out recheck approvals, retired entries, and older verdicts on the same entry", () => {
    const { db, item, verdict } = seed();
    const rechecked = item("Rechecked", "approved_trusted");
    verdict(rechecked.content_item_id, "approve_accurate", "2026-09-20T00:00:00Z", { requested_action: `${RECHECK_ASK} still true?` });
    const gone = item("Archived", "archived");
    verdict(gone.content_item_id, "approve_accurate", "2026-09-20T00:00:00Z");
    const twice = item("Twice");
    verdict(twice.content_item_id, "return_for_clarification", "2026-09-18T00:00:00Z", { reason: "Which region?" });
    verdict(twice.content_item_id, "approve_accurate", "2026-09-22T00:00:00Z");
    const open = verdictsToConfirm(db);
    expect(open.map((v) => [v.title, v.action])).toEqual([["Twice", "approve_accurate"]]);
    expect(verdictsFor(db, twice.content_item_id).map((v) => v.action)).toEqual(["approve_accurate", "return_for_clarification"]);
  });

  it("puts one act on Today that opens the oldest verdict's trust sheet", () => {
    const { db, item, verdict } = seed();
    const a = item("Older");
    const b = item("Newer");
    verdict(a.content_item_id, "approve_accurate", "2026-09-19T00:00:00Z");
    verdict(b.content_item_id, "mark_unsupported", "2026-09-21T00:00:00Z");
    const act = openActs(db, teamViewer()).find((x) => x.kind === "expert_verdicts");
    expect(act).toMatchObject({ title: "Confirm 2 expert reviews", href: `/content/${a.content_item_id}?decide=1`, objectLabel: "Library · from Maya Chen", group: "anytime" });
  });
});
