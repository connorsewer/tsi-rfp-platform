import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { workflow_events, rfp_opportunities } from "./schema";
import { TASK_OUTPUT_SCHEMAS } from "@/lib/ai-gateway/task-schemas";
import { ProvenanceEnvelopeSchema } from "@/lib/ai-gateway/contracts";
import { policyEntries } from "@/config/policy";
import { recordEvents } from "@/lib/domain/events";

describe("shared contracts", () => {
  it("migrates an in-memory db and appends ordered workflow events", () => {
    const db = openDb(":memory:");
    const rfp = db
      .insert(rfp_opportunities)
      .values({ rfp_name: "Saskatchewan RFP 26-26", issuer_name: "SGI", line_of_business: "TSI_CANADA" })
      .returning()
      .get();
    recordEvents(db, [
      { correlation_id: "c1", rfp_id: rfp.rfp_id, event_type: "rfp.created", actor_type: "system", actor_id: "test" },
      { correlation_id: "c1", rfp_id: rfp.rfp_id, event_type: "rfp.state_changed", actor_type: "user", actor_id: "nikki" },
    ]);
    const rows = db.select().from(workflow_events).all();
    expect(rows.map((r) => r.sequence)).toEqual([1, 2]);
    expect(rows[0].event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rfp.lifecycle_state).toBe("package_acquisition");
  });

  it("task-output schemas accept a safe failure and reject ids", () => {
    const failure = {
      status: "cannot_complete_safely",
      result: null,
      failure: { reason_code: "missing_source", summary: "no text", missing_inputs: ["package"], required_human_action: "upload" },
    };
    for (const schema of Object.values(TASK_OUTPUT_SCHEMAS)) expect(schema.safeParse(failure).success).toBe(true);
    const draft = TASK_OUTPUT_SCHEMAS["AI-TASK-009"].safeParse({
      status: "ok",
      failure: null,
      result: {
        response_item_id: "should-not-be-here",
        response_text: "x",
        claims: [],
        confidence_profile: { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 },
        unsupported_inferences: [],
        required_domain_reviews: [],
        open_questions: [],
      },
    });
    expect(draft.success).toBe(true);
    // zod strips unknown keys by default: persistence ids never survive a task output
    if (draft.success) expect("response_item_id" in (draft.data.result as object)).toBe(false);
  });

  it("provenance envelope requires human_confirmed and a provider", () => {
    expect(
      ProvenanceEnvelopeSchema.safeParse({
        task_id: "AI-TASK-003", task_version: "1.0.0", provider: "anthropic", model_id: "m", prompt_hash: "h",
        schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: new Date().toISOString(),
      }).success,
    ).toBe(false);
  });

  it("every policy value is pending approval unless its approver settled it, and then it says who and when", () => {
    const entries = policyEntries();
    expect(entries.length).toBeGreaterThan(5);
    const settled = entries.filter((e) => e.entry.status !== "pending_approval");
    // D-137: the Jev daily cap is approved. D-178: and $20 of OpenAI a person a week, D-207: $50 for a super admin. D-226: when the library gets RFP approvals.
    // D-506b: Connor approved the $20 first-draft cap per RFP (11 Nov). D-519: and drafting before the pursue decision (11 Nov, Lite 9). D-520: and the Triage checks not blocking a pursue (11 Nov, A3). D-521: and drafting not waiting on a checked list (11 Nov, A2 with A12). D-525: and a best guess for price, legal and certification questions (11 Nov, A6). D-530: and the narrower clean rule (16 Nov, B4). D-528 and D-529: and final QA starting by itself and the send reading the checks made at approval (18 Nov, B9 to B16).
    expect(settled.map((e) => e.path)).toEqual(["decision.triage_checks_block_pursue", "drafting.before_pursue", "drafting.list_holds_draft", "drafting.clean_strict", "drafting.best_guess_experts_only", "drafting.autopilot_cap_usd", "library.carry_rfp_approvals", "spend.per_user_usd", "spend.super_admin_usd", "spend.jev_daily_calls", "final_qa.starts_itself", "submission.checks_at_approval"]);
    expect(settled.every((e) => e.entry.approved_by && e.entry.approved_at)).toBe(true);
  });
});
