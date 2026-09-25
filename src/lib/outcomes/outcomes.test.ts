import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, practice_rfps, requirements, response_items, rfp_opportunities, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { recordOutcome } from "@/lib/export/submission";
import { reindexAll } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { debriefAnswers, editDebrief, listDebriefs, markAnswer, outcomePrior, outcomeSignals, recordDebrief, trackRecord, trackRecordSummary, winRate } from "./outcomes";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };

function item(db: Db, title: string, text: string, hash: string) {
  return db
    .insert(content_items)
    .values({ title, content_type: "narrative", content_text_or_reference: text, content_hash: hash, trust_status: "approved_trusted", origin: "library_doc" })
    .returning()
    .get();
}

function rfpWith(db: Db, name: string, issuer: string, answers: Array<{ sources: string[]; status?: "approved" | "drafted" }>, lob: "ARM" | "HCRCM" = "ARM") {
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: name, issuer_name: issuer, line_of_business: lob, lifecycle_state: "awaiting_outcome" })
    .returning()
    .get();
  const reqs = answers.map((a, i) => {
    const q = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: `Question ${i}`, normalized_requirement: `question ${i}`, category: "security", source_label: `4.0${i + 1}` })
      .returning()
      .get();
    db.insert(response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: `Answer ${i}`, status: a.status ?? "approved", source_content_item_ids: a.sources, confidence_profile: PROFILE })
      .run();
    return q;
  });
  return { rfp, reqs };
}

const outcome = (db: Db, rfp_id: string, final: "won" | "lost", reason?: string) =>
  recordOutcome(db, { rfp_id, deal_status: final === "won" ? "Won" : "Lost", rfp_disposition: null, final_outcome: final, outcome_reason: reason, confirmed_by: "nikki.parker" });

describe("recordDebrief", () => {
  it("needs an outcome first, then records the notes with an event", () => {
    const db = openDb(":memory:");
    const { rfp } = rfpWith(db, "SGI collections", "SGI", [{ sources: [] }]);
    expect(recordDebrief(db, { rfp_id: rfp.rfp_id, what_worked: "Pricing", recorded_by: "nikki.parker" })).toMatchObject({ ok: false });

    outcome(db, rfp.rfp_id, "lost");
    expect(recordDebrief(db, { rfp_id: rfp.rfp_id, what_worked: " ", what_to_change: "", recorded_by: "nikki.parker" })).toMatchObject({ ok: false });
    const r = recordDebrief(db, { rfp_id: rfp.rfp_id, what_to_change: "Start security early.", awarded_to: "Acme Recovery", recorded_by: "nikki.parker" });
    expect(r.ok).toBe(true);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "outcome.debrief_recorded")).all();
    expect(events).toHaveLength(1);
    expect(events[0].actor_type).toBe("user");
  });
});

describe("editDebrief (audit AE-2)", () => {
  it("corrects an earlier debrief in place, keeps who recorded it, and records both sides", () => {
    const db = openDb(":memory:");
    const { rfp } = rfpWith(db, "SGI collections", "SGI", [{ sources: [] }]);
    outcome(db, rfp.rfp_id, "lost");
    const first = recordDebrief(db, { rfp_id: rfp.rfp_id, what_worked: "Pricing", what_to_change: "Start security early.", recorded_by: "nikki.parker" });
    if (!first.ok) throw new Error(first.error);
    recordDebrief(db, { rfp_id: rfp.rfp_id, what_to_change: "Later notes.", recorded_by: "joana.x" });
    expect(listDebriefs(db, rfp.rfp_id)).toHaveLength(2);

    const r = editDebrief(db, { rfp_id: rfp.rfp_id, debrief_id: first.value.debrief_id, what_worked: "Pricing", what_to_change: "Start the security questionnaire in week one.", awarded_to: "Acme Recovery", actor_id: "connor.laughlin" });
    expect(r).toMatchObject({ ok: true, value: { recorded_by: "nikki.parker", recorded_at: first.value.recorded_at, awarded_to: "Acme Recovery" } });
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "outcome.debrief_edited")).all();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: "connor.laughlin", actor_type: "user", related_object_id: first.value.debrief_id });
    expect(events[0].metadata).toMatchObject({
      fields: ["what_to_change", "awarded_to"],
      before: { what_to_change: "Start security early.", awarded_to: null },
      after: { what_to_change: "Start the security questionnaire in week one.", awarded_to: "Acme Recovery" },
      recorded_by: "nikki.parker",
    });
  });

  it("refuses no change, empty notes, another RFP's debrief and an empty actor", () => {
    const db = openDb(":memory:");
    const { rfp } = rfpWith(db, "SGI collections", "SGI", [{ sources: [] }]);
    const other = rfpWith(db, "Denver Health AR", "Denver Health", [{ sources: [] }]).rfp;
    outcome(db, rfp.rfp_id, "lost");
    const d = recordDebrief(db, { rfp_id: rfp.rfp_id, what_worked: "Pricing", recorded_by: "nikki.parker" });
    if (!d.ok) throw new Error(d.error);
    const id = d.value.debrief_id;
    expect(editDebrief(db, { rfp_id: rfp.rfp_id, debrief_id: id, what_worked: " Pricing ", actor_id: "n" })).toMatchObject({ ok: false, error: "Nothing changed." });
    expect(editDebrief(db, { rfp_id: rfp.rfp_id, debrief_id: id, what_worked: "", what_to_change: " ", actor_id: "n" }).ok).toBe(false);
    expect(editDebrief(db, { rfp_id: other.rfp_id, debrief_id: id, what_worked: "New", actor_id: "n" }).ok).toBe(false);
    expect(editDebrief(db, { rfp_id: rfp.rfp_id, debrief_id: id, what_worked: "New", actor_id: " " }).ok).toBe(false);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "outcome.debrief_edited")).all()).toHaveLength(0);
  });
});

describe("markAnswer", () => {
  it("marks only approved answers, needs a reason to rework, and the latest mark wins", () => {
    const db = openDb(":memory:");
    const { rfp, reqs } = rfpWith(db, "SGI collections", "SGI", [{ sources: [] }, { sources: [], status: "drafted" }]);
    expect(markAnswer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[1].requirement_id, mark: "reuse", marked_by: "nikki.parker" })).toMatchObject({ ok: false });
    expect(markAnswer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, mark: "rework", marked_by: "nikki.parker" })).toMatchObject({ ok: false });
    expect(markAnswer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, mark: "reuse", marked_by: "nikki.parker" }).ok).toBe(true);
    expect(markAnswer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, mark: "rework", note: "Update the SOC 2 date.", marked_by: "nikki.parker" }).ok).toBe(true);

    const answers = debriefAnswers(db, rfp.rfp_id);
    expect(answers).toHaveLength(1);
    expect(answers[0].label).toBe("4.01");
    expect(answers[0].mark?.mark).toBe("rework");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "response_item.outcome_marked")).all()).toHaveLength(2);
  });
});

describe("outcome signals and ranking", () => {
  it("counts wins and marks per cited item and nudges search order", () => {
    const db = openDb(":memory:");
    const plain = item(db, "Multi factor authentication", "We use multi factor authentication for every login.", "a");
    const proven = item(db, "Multi factor authentication for staff at TSI", "We use multi factor authentication for every login.", "b");
    reindexAll(db);
    const before = searchContent(db, { query: "multi factor authentication" }).map((h) => h.content_item_id);
    expect(before[0]).toBe(plain.content_item_id);

    const { rfp, reqs } = rfpWith(db, "Won bid", "SGI", [{ sources: [proven.content_item_id] }]);
    outcome(db, rfp.rfp_id, "won");
    markAnswer(db, { rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, mark: "reuse", marked_by: "nikki.parker" });

    const signals = outcomeSignals(db);
    expect(signals.get(proven.content_item_id)).toEqual({ won: 1, lost: 0, reuse: 1, rework: 0 });
    expect(signals.has(plain.content_item_id)).toBe(false);
    expect(outcomePrior(signals.get(proven.content_item_id))).toBe(2);
    expect(outcomePrior({ won: 0, lost: 0, reuse: 0, rework: 9 })).toBe(-3);

    const after = searchContent(db, { query: "multi factor authentication" }).map((h) => h.content_item_id);
    expect(after[0]).toBe(proven.content_item_id);
    expect(new Set(after)).toEqual(new Set(before));
  });
});

describe("trackRecord and winRate", () => {
  it("lists past results for the same issuer and line of business, with the debrief", () => {
    const db = openDb(":memory:");
    const past = rfpWith(db, "SGI 2024 collections", "SGI", [{ sources: [] }]).rfp;
    outcome(db, past.rfp_id, "lost", "Price");
    recordDebrief(db, { rfp_id: past.rfp_id, what_to_change: "Price year two separately.", recorded_by: "nikki.parker" });
    const other = rfpWith(db, "Denver Health AR", "Denver Health", [{ sources: [] }]).rfp;
    outcome(db, other.rfp_id, "won");
    rfpWith(db, "Unrelated HCRCM bid", "Somewhere Else", [{ sources: [] }], "HCRCM");
    const now = rfpWith(db, "SGI 2026 collections", "sgi ", [{ sources: [] }]).rfp;

    const t = trackRecord(db, now.rfp_id);
    expect(t.issuer).toEqual({ won: 0, lost: 1 });
    expect(t.line_of_business).toEqual({ won: 1, lost: 1 });
    expect(t.lines[0]).toMatchObject({ rfp_name: "SGI 2024 collections", same_issuer: true, what_to_change: "Price year two separately." });
    expect(t.lines.map((l) => l.rfp_name)).not.toContain("Unrelated HCRCM bid");
    expect(trackRecordSummary(t, "ARM")).toContain("Price year two separately.");
    expect(trackRecordSummary(trackRecord(db, "missing"), "ARM")).toMatch(/No past outcome/);

    expect(winRate(db)).toEqual({ won: 1, lost: 1, unsettled: 0, other: 0, debriefed: 1, rate: 0.5 });
  });
});

describe("D-132: practice RFPs", () => {
  it("stay out of the win rate, similar bids and the outcome signals", () => {
    const db = openDb(":memory:");
    const cited = item(db, "Practice source", "We answer the phone.", "p");
    const real = rfpWith(db, "SGI 2024 collections", "SGI", [{ sources: [] }]).rfp;
    outcome(db, real.rfp_id, "lost", "Price");
    const practice = rfpWith(db, "Practice: City of Fairview", "SGI", [{ sources: [cited.content_item_id] }]);
    db.insert(practice_rfps).values({ rfp_id: practice.rfp.rfp_id, actor_id: "nikki.parker" }).run();
    outcome(db, practice.rfp.rfp_id, "won");
    recordDebrief(db, { rfp_id: practice.rfp.rfp_id, what_worked: "Everything.", recorded_by: "nikki.parker" });
    markAnswer(db, { rfp_id: practice.rfp.rfp_id, requirement_id: practice.reqs[0].requirement_id, mark: "reuse", marked_by: "nikki.parker" });
    const now = rfpWith(db, "SGI 2026 collections", "SGI", [{ sources: [] }]).rfp;

    expect(winRate(db)).toEqual({ won: 0, lost: 1, unsettled: 0, other: 0, debriefed: 0, rate: 0 });
    expect(trackRecord(db, now.rfp_id).lines.map((l) => l.rfp_id)).toEqual([real.rfp_id]);
    expect(outcomeSignals(db).has(cited.content_item_id)).toBe(false);
  });
});

describe("the search prior counts what shipped on reconciled bids (gaps review small fix)", () => {
  it("skips a win the CRM hasn't confirmed, and reads the receipt's versions over the approved ones", () => {
    const db = openDb(":memory:");
    const a = item(db, "A", "text a", "ha");
    const b = item(db, "B", "text b", "hb");
    const { rfp: pending } = rfpWith(db, "Pending win", "X", [{ sources: [a.content_item_id] }]);
    recordOutcome(db, { rfp_id: pending.rfp_id, deal_status: null, final_outcome: "won", confirmed_by: "nikki.parker" });
    expect(outcomeSignals(db).get(a.content_item_id)).toBeUndefined();

    const { rfp, reqs } = rfpWith(db, "Shipped win", "Y", [{ sources: [a.content_item_id] }]);
    // What went out was an earlier version that cited B.
    const shipped = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: reqs[0].requirement_id, response_text: "Shipped", status: "approved", source_content_item_ids: [b.content_item_id], confidence_profile: PROFILE, version: 0 }).returning().get();
    db.insert(submission_receipts).values({ rfp_id: rfp.rfp_id, submitted_at: "2026-09-01T00:00:00Z", submission_method: "portal", submitted_by: "nikki.parker", confirmation_type: "portal_screen", shipped_response_item_ids: [shipped.response_item_id] }).run();
    outcome(db, rfp.rfp_id, "won");
    const s = outcomeSignals(db);
    expect(s.get(b.content_item_id)?.won).toBe(1);
    expect(s.get(a.content_item_id)).toBeUndefined();
  });
});
