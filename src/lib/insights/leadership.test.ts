import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { RFP_LIFECYCLE_STATE, type RfpLifecycleState } from "@/lib/domain/enums";
import { intake_events, outcome_records, requirements, response_items, rfp_opportunities, submission_receipts } from "@/lib/domain/schema";
import { stageLabel, stageOfState, type StageKey } from "@/lib/rfp/stages";
import { lastQuarters, leadershipInsights, median, STAGE_GROUPS } from "./leadership";

const NOW = new Date("2026-09-23T12:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function rfp(db: Db, name: string, state: RfpLifecycleState, extra: Partial<typeof rfp_opportunities.$inferInsert> = {}) {
  return db
    .insert(rfp_opportunities)
    .values({ rfp_name: name, issuer_name: `${name} issuer`, lifecycle_state: state, ...extra })
    .returning()
    .get();
}

function answer(db: Db, rfp_id: string, ordinal: number, versions: Array<"drafted" | "approved">) {
  const q = db
    .insert(requirements)
    .values({ rfp_id, ordinal, requirement_text: `Q${ordinal}`, normalized_requirement: `q${ordinal}`, category: "security", source_label: `${ordinal}` })
    .returning()
    .get();
  versions.forEach((status, i) =>
    db.insert(response_items).values({ rfp_id, requirement_id: q.requirement_id, version: i + 1, response_text: "A", status }).run(),
  );
}

function outcome(db: Db, rfp_id: string, final: "won" | "lost" | "withdrawn", at: string) {
  db.insert(outcome_records).values({ rfp_id, final_outcome: final, reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: at }).run();
}

describe("STAGE_GROUPS", () => {
  it("places every open lifecycle state in exactly one stage and leaves closed states out", () => {
    const grouped = STAGE_GROUPS.flatMap((g) => g.states);
    expect(new Set(grouped).size).toBe(grouped.length);
    const open = RFP_LIFECYCLE_STATE.filter((s) => !s.endsWith("_closed"));
    expect([...grouped].sort()).toEqual([...open].sort());
  });

  // D-482: "Pursue approved" and "Tier assigned" sat under Triage here and under Plan & assign on the stage bar.
  it("puts each state in the stage the stage bar shows it in", () => {
    for (const g of STAGE_GROUPS.filter((g) => g.key !== "awaiting")) {
      for (const s of g.states) expect([s, stageOfState(s)]).toEqual([s, g.key]);
      expect(g.label).toBe(stageLabel(g.key as StageKey));
    }
  });
});

describe("helpers", () => {
  it("lists the last four calendar quarters ending with the current one", () => {
    expect(lastQuarters(NOW).map((q) => q.label)).toEqual(["Q4 2025", "Q1 2026", "Q2 2026", "Q3 2026"]);
  });
  it("takes the median of odd and even lists, and null for none", () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("leadershipInsights", () => {
  it("returns an honest empty state on an empty database", () => {
    const r = leadershipInsights(openDb(":memory:"), NOW);
    expect(r.active).toEqual({ count: 0, value_usd: 0, valued: 0 });
    expect(r.due).toEqual([]);
    expect(r.win.rate).toBeNull();
    expect(r.quarters.every((q) => q.won === 0 && q.lost === 0)).toBe(true);
    expect(r.cycle).toEqual({ median_days: null, submitted: 0 });
  });

  it("counts open RFPs by stage with value, and keeps closed ones out", () => {
    const db = openDb(":memory:");
    rfp(db, "A", "drafting", { estimated_total_value_usd: 2_000_000 });
    rfp(db, "B", "final_qa", { estimated_total_value_usd: 1_000_000 });
    rfp(db, "C", "drafting");
    rfp(db, "D", "lost_closed", { estimated_total_value_usd: 9_000_000 });
    const r = leadershipInsights(db, NOW);
    expect(r.active).toEqual({ count: 3, value_usd: 3_000_000, valued: 2 });
    expect(r.stages.find((s) => s.key === "draft")).toMatchObject({ count: 2, value_usd: 2_000_000, valued: 1 });
    expect(r.stages.find((s) => s.key === "review")).toMatchObject({ count: 1 });
  });

  it("lists what's due inside 30 days, soonest first, with questions done from the latest versions", () => {
    const db = openDb(":memory:");
    const soon = rfp(db, "Soon", "package_ready", { submission_deadline: inDays(2) });
    const later = rfp(db, "Later", "drafting", { submission_deadline: inDays(20) });
    rfp(db, "Far", "drafting", { submission_deadline: inDays(60) });
    rfp(db, "Sent", "submitted", { submission_deadline: inDays(5) });
    const late = rfp(db, "Late", "final_qa", { submission_deadline: inDays(-1) });
    answer(db, later.rfp_id, 1, ["approved"]);
    answer(db, later.rfp_id, 2, ["approved", "drafted"]); // reopened: the latest version is not approved
    answer(db, later.rfp_id, 3, ["drafted"]);
    const r = leadershipInsights(db, NOW);
    expect(r.due.map((d) => d.rfp_id)).toEqual([late.rfp_id, soon.rfp_id, later.rfp_id]);
    expect(r.due.find((d) => d.rfp_id === later.rfp_id)).toMatchObject({ questions: 3, done: 1, approved: 1, written: 3, days: 20 });
    expect(r.due.find((d) => d.rfp_id === soon.rfp_id)?.schedule).toBe("red");
    // Questions nobody has drafted yet still count: 0 of 2, never "no answers" or "1 of 1".
    answer(db, soon.rfp_id, 1, []);
    answer(db, soon.rfp_id, 2, []);
    expect(leadershipInsights(db, NOW).due.find((d) => d.rfp_id === soon.rfp_id)).toMatchObject({ questions: 2, done: 0, approved: 0, written: 0 });
    // A late RFP is counted as late, never as due or at risk: the tile and its list agree.
    expect(r.due_30).toBe(2);
    expect(r.late_30).toBe(1);
    expect(r.at_risk_30).toBe(1); // Soon: inside 72 hours before drafting.
  });

  it("counts calendar days on the RFP's own clock, as the RFPs list does", () => {
    const db = openDb(":memory:");
    // Just after midnight in New York, a deadline 28 calendar days out is 28 days and 16 hours away.
    const now = new Date("2026-09-24T04:05:00Z");
    const r = rfp(db, "Oct 22", "drafting", { submission_deadline: "2026-10-22T20:00:00Z", submission_timezone: "America/New_York" });
    expect(leadershipInsights(db, now).due.find((d) => d.rfp_id === r.rfp_id)?.days).toBe(28);
  });

  it("buckets each RFP's latest won or lost outcome by quarter", () => {
    const db = openDb(":memory:");
    const a = rfp(db, "A", "won_closed");
    const b = rfp(db, "B", "lost_closed");
    const c = rfp(db, "C", "withdrawn_closed");
    const d = rfp(db, "D", "won_closed");
    outcome(db, a.rfp_id, "won", "2026-08-01T00:00:00Z");
    outcome(db, b.rfp_id, "won", "2026-02-01T00:00:00Z");
    outcome(db, b.rfp_id, "lost", "2026-02-15T00:00:00Z"); // corrected later: the latest record wins
    outcome(db, c.rfp_id, "withdrawn", "2026-08-02T00:00:00Z");
    outcome(db, d.rfp_id, "won", "2024-01-01T00:00:00Z"); // older than the window
    const r = leadershipInsights(db, NOW);
    expect(r.quarters).toEqual([
      { label: "Q4 2025", won: 0, lost: 0 },
      { label: "Q1 2026", won: 0, lost: 1 },
      { label: "Q2 2026", won: 0, lost: 0 },
      { label: "Q3 2026", won: 1, lost: 0 },
    ]);
    expect(r.win).toMatchObject({ won: 2, lost: 1, other: 1 });
  });

  it("counts only settled outcomes in the win rate and the quarters", () => {
    const db = openDb(":memory:");
    const a = rfp(db, "A", "won_closed");
    const b = rfp(db, "B", "awaiting_outcome");
    const c = rfp(db, "C", "awaiting_outcome");
    outcome(db, a.rfp_id, "won", "2026-08-01T00:00:00Z");
    // Recorded in the app, still waiting on the CRM, and an open mismatch: neither counts yet.
    db.insert(outcome_records).values({ rfp_id: b.rfp_id, final_outcome: "won", reconciliation_status: "pending_confirmation", confirmed_by: "nikki.parker", confirmed_at: "2026-08-02T00:00:00Z" }).run();
    db.insert(outcome_records).values({ rfp_id: c.rfp_id, final_outcome: "lost", reconciliation_status: "mismatch", confirmed_by: "nikki.parker", confirmed_at: "2026-08-03T00:00:00Z" }).run();
    const r = leadershipInsights(db, NOW);
    expect(r.win).toMatchObject({ won: 1, lost: 0, unsettled: 2, rate: 1 });
    expect(r.quarters.at(-1)).toEqual({ label: "Q3 2026", won: 1, lost: 0 });
  });

  it("measures intake to first submission receipt over the last year", () => {
    const db = openDb(":memory:");
    const intake = db
      .insert(intake_events)
      .values({ source_channel: "shared_mailbox", received_datetime: "2026-08-01T00:00:00Z" })
      .returning()
      .get();
    const a = rfp(db, "A", "awaiting_outcome", { intake_event_id: intake.intake_event_id });
    const b = rfp(db, "B", "awaiting_outcome", { created_at: "2026-07-01T00:00:00Z" });
    const receipt = (rfp_id: string, at: string) =>
      db.insert(submission_receipts).values({ rfp_id, submitted_at: at, submission_method: "portal", submitted_by: "nikki.parker", confirmation_type: "portal_screen" }).run();
    receipt(a.rfp_id, "2026-08-21T00:00:00Z");
    receipt(a.rfp_id, "2026-08-25T00:00:00Z"); // a resend doesn't lengthen the cycle
    receipt(b.rfp_id, "2026-07-31T00:00:00Z");
    expect(leadershipInsights(db, NOW).cycle).toEqual({ median_days: 25, submitted: 2 });
  });
});
