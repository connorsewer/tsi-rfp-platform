import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import { recordOutcome, resolveOutcomeMismatch } from "@/lib/export/submission";
import { fitText, MIN_PEER_BIDS, readFit, type FitHistory, type PastBid, type PastQuestionnaire } from "./fit";
import { sectorOf, trackRecord } from "@/lib/outcomes/outcomes";
import { intakeFit, loadFitHistory } from "./history";

let n = 0;
const bid = (over: Partial<PastBid> = {}): PastBid => ({
  rfp_id: `r${++n}`,
  rfp_name: `Bid ${n}`,
  issuer_name: "Somewhere County",
  entity: "TSI",
  line_of_business: "ARM",
  rfx_type: "rfp",
  sector: null,
  final_outcome: "won",
  reason: null,
  what_to_change: null,
  ...over,
});
const q = (over: Partial<PastQuestionnaire> = {}): PastQuestionnaire => ({ rfp_id: `q${++n}`, line_of_business: "ARM", rfx_type: "rfp", questions: 40, covered: 30, ...over });
const opp = { issuer_name: "Unity Health", entity: "TSI" as const, line_of_business: "ARM" as const, rfx_type: "rfp" as const };

describe("readFit (opportunity radar)", () => {
  it("says nothing without history", () => {
    const f = readFit({ bids: [], questionnaires: [] }, opp);
    expect(f).toEqual({ client: null, peers: null, topLoss: null, coverage: null });
    expect(fitText(f)).toBeNull();
  });

  it("counts the same client, matched without case or punctuation", () => {
    const history: FitHistory = { bids: [bid({ issuer_name: "Unity Health" }), bid({ issuer_name: "unity health.", final_outcome: "lost" }), bid({ issuer_name: "Other Health" })], questionnaires: [] };
    const f = readFit(history, opp);
    expect(f.client).toEqual({ label: "Unity Health", won: 1, lost: 1 });
  });

  it("names the most specific peer group with enough bids, and widens when it has too few", () => {
    const sameType = Array.from({ length: MIN_PEER_BIDS }, () => bid({ rfx_type: "rfp" }));
    const rfq = [bid({ rfx_type: "rfq", final_outcome: "lost" })];
    expect(readFit({ bids: [...sameType, ...rfq], questionnaires: [] }, opp).peers).toMatchObject({ basis: "line_and_type", label: "ARM RFPs", won: 3, lost: 0 });
    // Only two ARM RFPs: the line as a whole (four bids) has enough.
    const few = [bid(), bid({ final_outcome: "lost" }), bid({ rfx_type: "rfq" }), bid({ rfx_type: "rfi", final_outcome: "lost" })];
    expect(readFit({ bids: few, questionnaires: [] }, opp).peers).toMatchObject({ basis: "line", label: "ARM bids", won: 2, lost: 2 });
    // No group reaches the bar: the one with the most history wins.
    const thin = [bid(), bid({ rfx_type: "rfq" })];
    expect(readFit({ bids: thin, questionnaires: [] }, opp).peers).toMatchObject({ basis: "line", won: 2 });
  });

  it("reads only bids the similar-bids list would count: same buyer or same line, never an entity or type alone", () => {
    const elsewhere = [bid({ entity: "TSI_CANADA", line_of_business: "HCRCM" }), bid({ line_of_business: "CXBPO", rfx_type: "rfp" }), bid({ line_of_business: "CXBPO", issuer_name: "Unity Health" })];
    const f = readFit({ bids: elsewhere, questionnaires: [] }, { ...opp, entity: "TSI_CANADA" });
    expect(f.peers).toBeNull();
    expect(f.client).toEqual({ label: "Unity Health", won: 1, lost: 0 });
  });

  it("uses a sector when both sides carry one", () => {
    const hospitals = Array.from({ length: 3 }, () => bid({ sector: "Healthcare" }));
    expect(readFit({ bids: hospitals, questionnaires: [] }, { ...opp, sector: "healthcare" }).peers).toMatchObject({ basis: "line_and_sector", label: "ARM bids in healthcare" });
  });

  it("leaves the opportunity out of its own history", () => {
    const self = bid({ rfp_id: "me", issuer_name: "Unity Health" });
    expect(readFit({ bids: [self], questionnaires: [] }, { ...opp, rfp_id: "me" }).client).toBeNull();
  });

  it("names the loss theme only once two losses share it, and never other", () => {
    const losses = [bid({ final_outcome: "lost", reason: "Price. Their rate was lower." }), bid({ final_outcome: "lost", reason: "Our fees came in high" }), bid({ final_outcome: "lost", reason: "Incumbent renewed" })];
    const f = readFit({ bids: [...losses, bid()], questionnaires: [] }, opp);
    expect(f.topLoss).toEqual({ themes: ["price"], count: 2, losses: 3 });
    const one = readFit({ bids: [bid({ final_outcome: "lost", reason: "Price" }), bid(), bid()], questionnaires: [] }, opp);
    expect(one.topLoss).toBeNull();
    const vague = readFit({ bids: [bid({ final_outcome: "lost", reason: "Not selected" }), bid({ final_outcome: "lost", reason: "No reason given" }), bid()], questionnaires: [] }, opp);
    expect(vague.topLoss).toBeNull();
  });

  it("names both themes when they tie", () => {
    const losses = [bid({ final_outcome: "lost", reason: "Price, Incumbent" }), bid({ final_outcome: "lost", reason: "Price, Incumbent" }), bid()];
    expect(readFit({ bids: losses, questionnaires: [] }, opp).topLoss?.themes).toEqual(["incumbent", "price"]);
  });

  it("reads the library share from past questionnaires of this kind, once there are enough questions", () => {
    const f = readFit({ bids: [], questionnaires: [q({ questions: 40, covered: 30 }), q({ questions: 20, covered: 12 }), q({ line_of_business: "HCRCM", covered: 0 })] }, opp);
    expect(f.coverage).toEqual({ share: 42 / 60, questions: 60, rfps: 2, basis: "line_and_type", label: "ARM RFPs" });
    expect(readFit({ bids: [], questionnaires: [q({ questions: 6, covered: 6 })] }, opp).coverage).toBeNull();
  });

  it("reads as one line", () => {
    const history: FitHistory = {
      bids: [bid({ issuer_name: "Unity Health" }), bid({ final_outcome: "lost", reason: "Price" }), bid({ final_outcome: "lost", reason: "Rates were too high" }), bid()],
      questionnaires: [q({ questions: 84, covered: 60 })],
    };
    const t = fitText(readFit(history, opp))!;
    expect(t.full).toBe("Unity Health 1 won, 0 lost · ARM RFPs 2 won, 2 lost, both losses on price · library answers backed 71% of 84 questions on past ARM RFPs");
    expect(t.short).toBe("ARM RFPs 2 won, 2 lost");
  });
});

// ------------------------------------------------------------------ against the database

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

function rfp(db: Db, name: string, issuer: string, over: Partial<typeof rfp_opportunities.$inferInsert> = {}) {
  return db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: issuer, line_of_business: "ARM", rfx_type: "rfp", lifecycle_state: "awaiting_outcome", ...over }).returning().get().rfp_id;
}
const outcome = (db: Db, rfp_id: string, deal: string | null, final: "won" | "lost", reason?: string) =>
  recordOutcome(db, { rfp_id, deal_status: deal, rfp_disposition: null, final_outcome: final, outcome_reason: reason, confirmed_by: "nikki.parker" });

describe("loadFitHistory", () => {
  it("counts only reconciled outcomes: aligned, or a mismatch a person resolved", () => {
    const db = openDb(":memory:");
    const aligned = rfp(db, "Aligned", "A County");
    outcome(db, aligned, "Won", "won");
    const waiting = rfp(db, "Waiting on Zoho", "B County");
    outcome(db, waiting, null, "lost");
    const open = rfp(db, "Open mismatch", "C County");
    outcome(db, open, "Won", "lost");
    const resolved = rfp(db, "Resolved mismatch", "D County");
    outcome(db, resolved, "Won", "lost");
    resolveOutcomeMismatch(db, { rfp_id: resolved, final_outcome: "lost", reason: "The award letter went to the incumbent.", resolved_by: "nikki.parker" });

    const h = loadFitHistory(db);
    expect(h.bids.map((b) => [b.rfp_name, b.final_outcome]).sort()).toEqual([
      ["Aligned", "won"],
      ["Resolved mismatch", "lost"],
    ]);
  });

  it("reads a questionnaire that went out: questions backed by a library answer still in use", () => {
    const db = openDb(":memory:");
    const live = db.insert(content_items).values({ title: "Live", content_type: "narrative", content_text_or_reference: "x", content_hash: "a", trust_status: "approved_trusted", origin: "library_doc" }).returning().get().content_item_id;
    const gone = db.insert(content_items).values({ title: "Gone", content_type: "narrative", content_text_or_reference: "y", content_hash: "b", trust_status: "superseded", origin: "library_doc" }).returning().get().content_item_id;
    const sent = rfp(db, "Sent", "E County");
    const drafting = rfp(db, "Drafting", "F County", { lifecycle_state: "drafting" });
    const sources = [[live], [gone], [], null];
    for (const [i, s] of sources.entries()) {
      for (const id of [sent, drafting]) {
        const r = db.insert(requirements).values({ rfp_id: id, ordinal: i, requirement_text: `Q${i}`, normalized_requirement: `q${i}`, category: "x", source_label: `${i}` }).returning().get();
        if (s) db.insert(response_items).values({ rfp_id: id, requirement_id: r.requirement_id, response_text: "a", status: "approved", source_content_item_ids: s, confidence_profile: PROFILE }).run();
      }
    }
    expect(loadFitHistory(db).questionnaires).toEqual([{ rfp_id: sent, line_of_business: "ARM", rfx_type: "rfp", questions: 4, covered: 1 }]);
  });

  it("counts the same bids as Decide's similar past bids", () => {
    const db = openDb(":memory:");
    for (const [i, final] of (["won", "lost", "lost"] as const).entries()) {
      const id = rfp(db, `Past ${i}`, i === 0 ? "Unity Health" : "Elsewhere");
      outcome(db, id, final === "won" ? "Won" : "Lost", final, final === "lost" ? "Price" : undefined);
    }
    // Waiting on Zoho: neither the list nor the line counts it.
    outcome(db, rfp(db, "Waiting", "Unity Health"), null, "lost");
    const now = rfp(db, "Unity Health AR", "Unity Health", { lifecycle_state: "decision_pending" });

    const list = trackRecord(db, now, Infinity);
    expect(list.all).toEqual({ won: 1, lost: 2 });
    const f = readFit(loadFitHistory(db), { rfp_id: now, issuer_name: "Unity Health", entity: "TSI", line_of_business: "ARM", rfx_type: "rfp" });
    expect(f.client).toMatchObject(list.issuer);
    expect(f.peers).toMatchObject(list.line_of_business);

    const fromIntake = intakeFit(loadFitHistory(db), { issuer_name: "Unity Health", suggested_line: "ARM", line_beside: null, rfx_type: "rfp" });
    expect(fromIntake?.full).toBe("Unity Health 1 won, 0 lost · ARM RFPs 1 won, 2 lost, both losses on price");
    // A Canada read: the line is the one beside it.
    expect(intakeFit(loadFitHistory(db), { issuer_name: null, suggested_line: "TSI_CANADA", line_beside: "ARM", rfx_type: null })?.short).toBe("ARM bids 1 won, 2 lost");
  });

  it("reads a sector only from a Zoho column that names one", () => {
    expect(sectorOf({ Sector: "Healthcare" })).toBe("Healthcare");
    expect(sectorOf({ Industry: "-" })).toBeNull();
    expect(sectorOf({})).toBeNull();
    const db = openDb(":memory:");
    const id = rfp(db, "Z", "Z County");
    db.insert(zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id: id, row: { Industry: "Government" } }).run();
    outcome(db, id, "Won", "won");
    expect(loadFitHistory(db).bids[0]?.sector).toBe("Government");
  });
});
