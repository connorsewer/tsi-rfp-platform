import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { recordOutcome } from "@/lib/export/submission";
import { libraryUsed } from "@/lib/draft/library-used";
import { inLossesOnly, lossThemes, winningMaterial } from "./lessons";
import { outcomeSignals, recordDebrief, trackRecord } from "./outcomes";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

const item = (db: Db, title: string, trust: "approved_trusted" | "superseded" = "approved_trusted") =>
  db.insert(content_items).values({ title, content_type: "narrative", content_text_or_reference: title, content_hash: title, trust_status: trust, origin: "library_doc" }).returning().get().content_item_id;

function bid(db: Db, name: string, issuer: string, sources: string[][], lob: "ARM" | "HCRCM" = "ARM") {
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: issuer, line_of_business: lob, lifecycle_state: "awaiting_outcome" }).returning().get();
  sources.forEach((s, i) => {
    const q = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: `Question ${i}`, normalized_requirement: `question ${i}`, category: "security", source_label: `4.0${i + 1}` })
      .returning()
      .get();
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "a", status: "approved", source_content_item_ids: s, confidence_profile: PROFILE }).run();
  });
  return rfp.rfp_id;
}

const result = (db: Db, rfp_id: string, final: "won" | "lost", reason?: string) =>
  recordOutcome(db, { rfp_id, deal_status: final === "won" ? "Won" : "Lost", rfp_disposition: null, final_outcome: final, outcome_reason: reason, confirmed_by: "nikki.parker" });

function seed() {
  const db = openDb(":memory:");
  const approach = item(db, "Collections approach");
  const staffing = item(db, "Staffing model");
  const oldRates = item(db, "2023 rate card");
  const retired = item(db, "Old approach", "superseded");
  const lostA = bid(db, "SGI 2023", "SGI", [[oldRates]]);
  result(db, lostA, "lost", "Our pricing came in 20% above the winner");
  recordDebrief(db, { rfp_id: lostA, what_to_change: "Lead with references from provincial clients.", recorded_by: "nikki.parker" });
  const lostB = bid(db, "Manitoba Public Insurance", "MPI", [[oldRates]]);
  result(db, lostB, "lost", "Incumbent renewed");
  const won = bid(db, "Denver Health AR", "Denver Health", [[approach, retired], [staffing, approach]]);
  result(db, won, "won");
  const wonToo = bid(db, "ICBC collections", "ICBC", [[approach]]);
  result(db, wonToo, "won");
  const other = bid(db, "Unrelated revenue cycle", "Elsewhere", [[staffing]], "HCRCM");
  result(db, other, "won");
  const now = bid(db, "SGI 2026", "SGI", [[oldRates, approach]]);
  return { db, now, approach, staffing, oldRates };
}

describe("lessons at the pursue decision", () => {
  it("groups the similar losses into plain themes", () => {
    const { db, now } = seed();
    expect(lossThemes(trackRecord(db, now, Infinity))).toEqual([
      { theme: "experience", count: 1 },
      { theme: "incumbent", count: 1 },
      { theme: "price", count: 1 },
    ]);
  });

  it("names the library answers the similar wins were built from, most wins first, retired ones left out", () => {
    const { db, now, approach, staffing } = seed();
    expect(winningMaterial(db, now)).toEqual([
      { content_item_id: approach, title: "Collections approach", wins: 2 },
      { content_item_id: staffing, title: "Staffing model", wins: 1 },
    ]);
  });

  it("marks an answer cited only in losses for rework in Library used", () => {
    const { db, now, oldRates, approach } = seed();
    const signals = outcomeSignals(db);
    expect(inLossesOnly(signals.get(oldRates))).toBe(true);
    expect(inLossesOnly(signals.get(approach))).toBe(false);
    const rows = libraryUsed(db, now).rows;
    expect(rows.find((r) => r.id === oldRates)?.losses_only).toBe(2);
    expect(rows.find((r) => r.id === approach)?.losses_only).toBeNull();
    // Weakest first: the loss-only item sorts ahead of the approved one.
    expect(rows[0].id).toBe(oldRates);
  });
});
