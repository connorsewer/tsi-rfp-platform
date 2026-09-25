import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { outcome_records, requirements, response_items, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import type { Entity, LineOfBusiness, RfxType } from "@/lib/domain/enums";
import { trackRecord } from "./outcomes";
import { questionWords, sharedQuestions, similarity, SHARED_QUESTIONS_MIN } from "./similar";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

const QUESTIONS = [
  "Describe your collection process for accounts placed with your agency",
  "Explain how you verify debtor contact information before calling",
  "List the licenses your agency holds in each state",
  "Describe your complaint handling and escalation process",
  "How do you secure consumer data at rest and in transit",
  "Provide three client references for similar collection programs",
];

interface Bid {
  name: string;
  issuer: string;
  lob?: LineOfBusiness;
  entity?: Entity;
  type?: RfxType | null;
  outcome?: "won" | "lost" | "cancelled";
  at?: string;
  questions?: string[];
  answers?: number;
  zoho?: boolean;
  /** Still waiting on Zoho: not a counted outcome. */
  pending?: boolean;
}

function bid(db: Db, b: Bid): string {
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: b.name, issuer_name: b.issuer, line_of_business: b.lob ?? "ARM", entity: b.entity ?? "TSI", rfx_type: b.type === undefined ? "rfp" : b.type, lifecycle_state: b.outcome ? "awaiting_outcome" : "decision_pending" })
    .returning()
    .get();
  (b.questions ?? []).forEach((q, i) => {
    const r = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: q, normalized_requirement: q.toLowerCase(), category: "operations" }).returning().get();
    if (i < (b.answers ?? 0)) db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: "a", status: "approved", source_content_item_ids: [], confidence_profile: PROFILE }).run();
  });
  if (b.outcome) db.insert(outcome_records).values({ rfp_id: rfp.rfp_id, final_outcome: b.outcome, reconciliation_status: b.pending ? "pending_confirmation" : "aligned", confirmed_by: "nikki.parker", confirmed_at: b.at ?? "2025-03-01T00:00:00.000Z" }).run();
  if (b.zoho) db.insert(zoho_rfp_records).values({ zoho_record_id: `z-${b.name}`, rfp_id: rfp.rfp_id, disposition: b.outcome ?? null, submission_date: b.at ?? null }).run();
  return rfp.rfp_id;
}

describe("similarity (AI plan 6.1)", () => {
  const me = { issuer_name: "City of Springfield", line_of_business: "ARM", entity: "TSI", rfx_type: "rfp" };

  it("counts the same buyer, however the name is written", () => {
    const s = similarity(me, { issuer_name: "The City of Springfield, Inc.", line_of_business: "HCRCM", entity: "TSI", rfx_type: "rfq" }, 0);
    expect(s.similar).toBe(true);
    expect(s.same_buyer).toBe(true);
  });

  it("counts the same line of business, and ranks entity and type above a bare line match", () => {
    const bare = similarity(me, { issuer_name: "Shelbyville", line_of_business: "ARM", entity: null, rfx_type: null }, 0);
    const close = similarity(me, { issuer_name: "Shelbyville", line_of_business: "ARM", entity: "TSI", rfx_type: "rfp" }, 0);
    expect(bare.similar && close.similar).toBe(true);
    expect(close.score).toBeGreaterThan(bare.score);
  });

  it("counts another line only when it asked enough of the same questions", () => {
    const other = { issuer_name: "Capital City", line_of_business: "CXBPO", entity: "TSI", rfx_type: "rfp" };
    expect(similarity(me, other, SHARED_QUESTIONS_MIN - 1).similar).toBe(false);
    expect(similarity(me, other, SHARED_QUESTIONS_MIN).similar).toBe(true);
    // The same entity and type alone never make a bid similar.
    expect(similarity(me, other, 0).similar).toBe(false);
  });

  it("matches a question reworded a little, not a different question", () => {
    const mine = [questionWords("Describe your complaint handling and escalation process")];
    expect(sharedQuestions(mine, [questionWords("Please describe the complaint handling and escalation process you use")])).toBe(1);
    expect(sharedQuestions(mine, [questionWords("Describe your data retention and destruction process")])).toBe(0);
    // A two-word question is too thin to call the same.
    expect(sharedQuestions([questionWords("Pricing sheet")], [questionWords("Pricing sheet")])).toBe(0);
  });
});

describe("trackRecord: similar past bids", () => {
  function seed() {
    const db = openDb(":memory:");
    const now = bid(db, { name: "Springfield 2026", issuer: "City of Springfield", questions: QUESTIONS });
    bid(db, { name: "Springfield 2022", issuer: "City of Springfield", outcome: "lost", at: "2022-05-01T00:00:00.000Z", questions: QUESTIONS.slice(0, 2), answers: 2 });
    bid(db, { name: "Shelbyville ARM", issuer: "Shelbyville", outcome: "won", at: "2024-02-01T00:00:00.000Z", zoho: true });
    bid(db, { name: "Ogdenville call center", issuer: "Ogdenville", lob: "CXBPO", outcome: "won", at: "2023-07-01T00:00:00.000Z", questions: QUESTIONS.slice(0, 5) });
    bid(db, { name: "North Haverbrook revenue cycle", issuer: "North Haverbrook", lob: "HCRCM", outcome: "lost", questions: QUESTIONS.slice(0, 1) });
    bid(db, { name: "Still open", issuer: "City of Springfield" });
    bid(db, { name: "Springfield waiting on Zoho", issuer: "City of Springfield", outcome: "won", pending: true });
    bid(db, { name: "Shelbyville cancelled", issuer: "Shelbyville", outcome: "cancelled" });
    return { db, now };
  }

  it("says how many, since when and how many won, with the closest first", () => {
    const { db, now } = seed();
    const t = trackRecord(db, now, Infinity);
    expect(t.all).toEqual({ won: 2, lost: 1 });
    expect(t.since).toBe("2022");
    expect(t.questions).toBe(QUESTIONS.length);
    expect(t.lines.map((l) => l.rfp_name)).toEqual(["Springfield 2022", "Shelbyville ARM", "Ogdenville call center"]);
  });

  it("leaves out an open bid, one with nothing in common, and any result that isn't a reconciled win or loss", () => {
    const { db, now } = seed();
    const names = trackRecord(db, now, Infinity).lines.map((l) => l.rfp_name);
    expect(names).not.toContain("Still open");
    expect(names).not.toContain("Springfield waiting on Zoho");
    expect(names).not.toContain("Shelbyville cancelled");
    expect(names).not.toContain("North Haverbrook revenue cycle");
  });

  it("carries why each is similar, the answers it used and where it came from", () => {
    const { db, now } = seed();
    const [springfield, shelbyville, ogdenville] = trackRecord(db, now, Infinity).lines;
    expect(springfield).toMatchObject({ same_issuer: true, shared_questions: 2, answers: 2, from_zoho: false, at: "2022-05-01T00:00:00.000Z" });
    expect(shelbyville).toMatchObject({ same_issuer: false, same_line: true, same_type: true, answers: 0, from_zoho: true });
    expect(ogdenville).toMatchObject({ same_line: false, shared_questions: 5 });
  });

  it("counts every similar bid in the headline, not only the ones listed", () => {
    const { db, now } = seed();
    const t = trackRecord(db, now, 1);
    expect(t.lines).toHaveLength(1);
    expect(t.all.won + t.all.lost).toBe(3);
  });
});
