import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { outcome_records, people, rfp_opportunities } from "@/lib/domain/schema";
import { winRate } from "@/lib/outcomes/outcomes";
import { dataToFix, NO_RESULT_AFTER_DAYS, type FixKey } from "./data-fix";

const NOW = new Date("2026-10-28T18:00:00Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function rfp(db: Db, name: string, state: RfpLifecycleState, extra: Partial<typeof rfp_opportunities.$inferInsert> = {}) {
  return db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: `${name} issuer`, lifecycle_state: state, ...extra }).returning().get();
}

const names = (db: Db, key: FixKey) => dataToFix(db, NOW).groups.find((g) => g.key === key)!.rows.map((r) => r.rfp);

describe("dataToFix", () => {
  it("lists a bid sent more than 90 days ago with no result, oldest first, and leaves a recent one waiting", () => {
    const db = openDb(":memory:");
    const owner = db.insert(people).values({ name: "Barb Lucas" }).returning().get();
    rfp(db, "Recent", "awaiting_outcome", { submission_deadline: inDays(-30) });
    rfp(db, "Old", "awaiting_outcome", { submission_deadline: inDays(-120), opportunity_owner_id: owner.person_id });
    rfp(db, "Older", "awaiting_outcome", { submission_deadline: inDays(-400) });
    const g = dataToFix(db, NOW).groups.find((x) => x.key === "no_result")!;
    expect(g.rows.map((r) => r.rfp)).toEqual(["Older", "Old"]);
    expect(g.rows[1]).toMatchObject({ owner: "Barb Lucas", days_past: 120 });
    expect(g.rows[0].href).toMatch(/\/submission\/debrief#d-outcome$/);
    expect(g.why).toContain(String(NO_RESULT_AFTER_DAYS));
  });

  it("lists a won result the CRM has not matched, and the win rate leaves the same bid out", () => {
    const db = openDb(":memory:");
    const a = rfp(db, "Waiting on CRM", "awaiting_outcome", { submission_deadline: inDays(-200) });
    db.insert(outcome_records).values({ rfp_id: a.rfp_id, final_outcome: "won", reconciliation_status: "pending_confirmation", confirmed_by: "nikki.parker", confirmed_at: inDays(-10) }).run();
    const b = rfp(db, "Settled", "won_closed", { submission_deadline: inDays(-200) });
    db.insert(outcome_records).values({ rfp_id: b.rfp_id, final_outcome: "won", reconciliation_status: "aligned", confirmed_by: "nikki.parker", confirmed_at: inDays(-10) }).run();
    expect(names(db, "crm_differs")).toEqual(["Waiting on CRM"]);
    // It has a result, so it is not also a bid with no result.
    expect(names(db, "no_result")).toEqual([]);
    expect(winRate(db).unsettled).toBe(1);
  });

  it("lists an open RFP past its deadline, and live RFPs with no writer (past triage) or no value", () => {
    const db = openDb(":memory:");
    rfp(db, "Late", "drafting", { submission_deadline: inDays(-9), estimated_total_value_usd: 1, proposal_writer_ids: ["neil.reforsado"] });
    rfp(db, "In triage", "decision_pending", { submission_deadline: inDays(20), estimated_total_value_usd: 1 });
    rfp(db, "No writer", "planning", { submission_deadline: inDays(20), estimated_total_value_usd: 1 });
    rfp(db, "No value", "drafting", { submission_deadline: inDays(10), proposal_writer_ids: ["neil.reforsado"] });
    rfp(db, "Closed", "lost_closed", { submission_deadline: inDays(-9) });
    expect(names(db, "past_deadline")).toEqual(["Late"]);
    expect(names(db, "no_writer")).toEqual(["No writer"]);
    expect(names(db, "no_value")).toEqual(["No value"]);
    expect(dataToFix(db, NOW).total).toBe(3);
  });

  it("names who can fix each kind", () => {
    const who = Object.fromEntries(dataToFix(openDb(":memory:"), NOW).groups.map((g) => [g.key, g.who]));
    expect(who).toEqual({ no_result: "writer", crm_differs: "writer", past_deadline: "super_admin", no_writer: "super_admin", no_value: "super_admin" });
  });
});
