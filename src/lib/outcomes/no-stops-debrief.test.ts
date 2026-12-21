import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordOutcome } from "@/lib/export/submission";
import { debriefAnswers, markAnswer, recordDebrief } from "./outcomes";

/** D-545: the post-mortem never waits. A bid sent outside Signet has no receipt here, and the lessons may come before the outcome. */
describe("Debrief for any RFP", () => {
  function seed() {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Sent elsewhere", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "1.01", category: "security", requirement_text: "q", normalized_requirement: "q" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved" }).run();
    return { db, rfp_id: rfp.rfp_id, requirement_id: q.requirement_id };
  }

  it("records a debrief with no outcome and no receipt, and its event says no outcome was read", () => {
    const { db, rfp_id } = seed();
    const r = recordDebrief(db, { rfp_id, recorded_by: "joana.reyes", what_worked: "Clear pricing.", what_to_change: null, awarded_to: null });
    expect(r.ok && r.value.outcome_record_id).toBeNull();
    const e = db.select().from(S.workflow_events).all().find((x) => x.event_type === "outcome.debrief_recorded")!;
    expect(e.metadata).toMatchObject({ outcome_record_id: null, final_outcome: null });
  });

  it("records an outcome with no receipt in Signet", () => {
    const { db, rfp_id } = seed();
    expect(recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", confirmed_by: "joana.reyes" }).ok).toBe(true);
  });

  it("marks an answer to rework with no note", () => {
    const { db, rfp_id, requirement_id } = seed();
    expect(markAnswer(db, { rfp_id, requirement_id, mark: "rework", note: "", marked_by: "joana.reyes" }).ok).toBe(true);
  });

  it("marks the answer that shipped when nobody approved it in Signet", () => {
    const { db, rfp_id, requirement_id } = seed();
    const latest = db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: "Yes, with a change.", status: "drafted", version: 2 }).returning().get();
    expect(debriefAnswers(db, rfp_id)).toMatchObject([{ requirement_id, response_item_id: latest.response_item_id, version: 2 }]);
    const r = markAnswer(db, { rfp_id, requirement_id, mark: "reuse", note: null, marked_by: "joana.reyes" });
    expect(r.ok && r.value.response_item_id).toBe(latest.response_item_id);
    const e = db.select().from(S.workflow_events).all().find((x) => x.event_type === "response_item.outcome_marked")!;
    expect(e.metadata).toMatchObject({ version: 2, approved: false });
  });
});
