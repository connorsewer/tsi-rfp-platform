import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { freshnessChecks } from "./checks";

describe("freshnessChecks (D-088)", () => {
  it("names a deadline the CRM disagrees with and a summary older than the files, on live RFPs only", () => {
    const db = openDb(":memory:");
    const rfp = (values: Partial<typeof S.rfp_opportunities.$inferInsert>) =>
      db.insert(S.rfp_opportunities).values({ rfp_name: "Prairie Insurance RFP 26-26", issuer_name: "Prairie Insurance", ...values }).returning().get();
    const live = rfp({ lifecycle_state: "drafting", submission_deadline: "2026-10-22T20:00:00.000Z" });
    const sent = rfp({ lifecycle_state: "awaiting_outcome", submission_deadline: "2026-10-22T20:00:00.000Z" });
    const close = rfp({ lifecycle_state: "drafting", submission_deadline: "2026-09-14T19:00:00.000Z" });
    const due = { "RFP Name": "x", "Due Date": "2026-09-14T14:00:00-05:00" };
    db.insert(S.zoho_rfp_records).values([
      { zoho_record_id: "a", rfp_id: live.rfp_id, zoho_number: "RFPS - 201", row: { "Record Id": "a", ...due } },
      { zoho_record_id: "b", rfp_id: sent.rfp_id, row: { "Record Id": "b", ...due } },
      { zoho_record_id: "c", rfp_id: close.rfp_id, row: { "Record Id": "c", ...due } },
    ]).run();

    const deciding = rfp({ lifecycle_state: "decision_pending" });
    db.insert(S.triage_decision_packages).values({ rfp_id: deciding.rfp_id, package_completeness_summary: "s", executive_summary: "s", gate_summary: {}, attractiveness_summary: {}, delivery_feasibility_summary: {}, risk_summary: {}, recommended_decision: "pursue", recommended_support_tier: "standard", recommendation_confidence: 0.7, generated_at: "2026-09-20T00:00:00.000Z" }).run();
    db.insert(S.package_items).values({ rfp_id: deciding.rfp_id, source_type: "manual_upload", normalized_display_name: "Addendum 1.pdf", captured_by: "nikki.parker", storage_reference: "x", downloaded_or_captured_at: "2026-09-21T00:00:00.000Z" }).run();

    const items = freshnessChecks(db);
    expect(items.map((i) => [i.kind, i.rfp_id])).toEqual([
      ["deadline_disagrees", live.rfp_id],
      ["summary_before_files", deciding.rfp_id],
    ]);
    expect(items[0].text).toMatch(/Oct 22, 2026.*RFPS - 201.*Sep 14, 2026/);
    expect(items[1].text).toMatch(/before a file was added/);
  });
});
