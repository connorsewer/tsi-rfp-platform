import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { outcome_records, people, rfp_opportunities } from "@/lib/domain/schema";
import { winRate } from "@/lib/outcomes/outcomes";
import { dataToFix, NO_RESULT_AFTER_DAYS, type FixKey } from "./data-fix";
import { whoCanLine } from "@/lib/shell/who-can-words";
import { noResultCount } from "./no-result";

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

  it("lists an open RFP past its deadline, and live RFPs with no writer or lead, or no value", () => {
    const db = openDb(":memory:");
    rfp(db, "Late", "drafting", { submission_deadline: inDays(-9), estimated_total_value_usd: 1, proposal_writer_ids: ["neil.reforsado"] });
    // Team counts a bid under its lead when no writer is named, so this one is not a gap.
    rfp(db, "Lead only", "planning", { submission_deadline: inDays(20), estimated_total_value_usd: 1, rfp_lead_id: "nikki.parker" });
    rfp(db, "No writer", "decision_pending", { submission_deadline: inDays(20), estimated_total_value_usd: 1 });
    rfp(db, "No value", "drafting", { submission_deadline: inDays(10), proposal_writer_ids: ["neil.reforsado"] });
    rfp(db, "Closed", "lost_closed", { submission_deadline: inDays(-9) });
    expect(names(db, "past_deadline")).toEqual(["Late"]);
    expect(names(db, "no_writer")).toEqual(["No writer"]);
    expect(names(db, "no_value")).toEqual(["No value"]);
    expect(dataToFix(db, NOW).total).toBe(3);
  });

  it("names who can fix each kind, from the gate on the act behind the link", () => {
    const who = Object.fromEntries(dataToFix(openDb(":memory:"), NOW).groups.map((g) => [g.key, [g.who, whoCanLine(g.gate, g.fix)]]));
    expect(who).toEqual({
      no_result: ["writer", "Only writers and super admins can record a result."],
      crm_differs: ["writer", "Only writers and super admins can change a result."],
      past_deadline: ["writer", "Only writers and super admins can say whether an RFP went out."],
      no_writer: ["writer", "Only writers and super admins can name a writer."],
      no_value: ["writer", "Only writers and super admins can add the value."],
    });
  });

  it("counts days past in the RFP's own zone, so a deadline late last night is one day ago", () => {
    const db = openDb(":memory:");
    // 11 PM Eastern on 27 Oct is 03:00Z on 28 Oct, fifteen hours before NOW: one calendar day in New York.
    rfp(db, "Last night", "drafting", { submission_deadline: "2026-10-28T03:00:00Z", submission_timezone: "America/New_York", proposal_writer_ids: ["neil.reforsado"], estimated_total_value_usd: 1 });
    expect(dataToFix(db, NOW).groups.find((g) => g.key === "past_deadline")!.rows[0].days_past).toBe(1);
  });

  it("counts the same bids with no result as the narrow count the Leadership tile reads", () => {
    const db = openDb(":memory:");
    rfp(db, "Old", "awaiting_outcome", { submission_deadline: inDays(-120) });
    rfp(db, "Older", "awaiting_outcome", { submission_deadline: inDays(-400) });
    rfp(db, "Recent", "awaiting_outcome", { submission_deadline: inDays(-30) });
    expect(noResultCount(db, NOW)).toBe(names(db, "no_result").length);
    expect(noResultCount(db, NOW)).toBe(2);
  });

  it("reads a deadline with no zone as Eastern before measuring the 90 days", () => {
    const db = openDb(":memory:");
    // 4 PM Eastern on 30 Jul is 20:00Z, two hours inside the 90 days before NOW; read as UTC it would be outside.
    // An older row, from before the app refused a due time with no zone: planted the way it got in.
    const old = rfp(db, "Zone-less", "awaiting_outcome");
    db.$client.prepare("UPDATE rfp_opportunities SET submission_deadline = ? WHERE rfp_id = ?").run("2026-07-30T16:00", old.rfp_id);
    expect(noResultCount(db, NOW)).toBe(0);
  });
});
