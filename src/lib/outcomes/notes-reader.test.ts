import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { recordOutcome } from "@/lib/export/submission";
import { markAnswer, recordDebrief } from "./outcomes";
import { pendingNotes, readOutcomeNotes } from "./notes-reader";

const PROFILE = { source_support: 0.9, requirement_coverage: 0.9, freshness: 0.9, promise_risk: 0.9, overall: 0.9 };
const NOTICE = "Thank you for your proposal. After evaluation, the contract has been awarded to Acme Recovery Ltd. Your pricing was 12% above the winning bid. Your security section scored well.";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI collections", issuer_name: "SGI", lifecycle_state: "awaiting_outcome" }).returning().get();
  const q = (i: number) => {
    const r = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: `Question ${i}`, normalized_requirement: "x", category: "security", source_label: `4.0${i + 1}` }).returning().get();
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: `Answer ${i}`, status: "approved", source_content_item_ids: [], confidence_profile: PROFILE }).run();
    return r.requirement_id;
  };
  return { db, rfp_id: rfp.rfp_id, security: q(0), pricing: q(1) };
}

function reader(result: Record<string, unknown>): AiGateway & { inputs: unknown[] } {
  const inputs: unknown[] = [];
  return {
    inputs,
    async generate<I, O>(task: AiTask<I, O>, input: I) {
      inputs.push(input);
      return { ai_run_id: "stub", output: { status: "ok", failure: null, result } as O, provenance: { task_id: task.id } as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } };
    },
    async judge() {
      throw new Error("no judge here");
    },
  };
}

const read = (over: Record<string, unknown> = {}) => ({
  kind: "regret_notice",
  final_outcome: "lost",
  awarded_to: "Acme Recovery Ltd.",
  loss_themes: ["price", "made_up"],
  outcome_reason: "Price was 12% above the winning bid.",
  client_feedback: "Security scored well.",
  what_worked: "The security section.",
  what_to_change: "",
  answer_marks: [],
  ...over,
});

describe("reading a notice or the debrief notes (D-118)", () => {
  it("proposes the outcome, the winner the text names, known themes and marks for this RFP's answers", async () => {
    const { db, rfp_id, security } = setup();
    const gateway = reader(read({ answer_marks: [{ requirement_id: security, mark: "reuse", note: "Scored well." }, { requirement_id: "not-on-this-rfp", mark: "rework", note: "x" }] }));
    const r = await readOutcomeNotes(db, gateway, { rfp_id, text: NOTICE, actor_id: "nikki.parker", correlation_id: "c" });
    if (!r.ok) throw new Error(r.error);
    expect(r.proposal).toMatchObject({ final_outcome: "lost", awarded_to: "Acme Recovery Ltd", loss_themes: ["price"], marks: [{ requirement_id: security, mark: "reuse" }] });
    // The notice goes to the model fenced; the event keeps the proposal, not the pasted words.
    expect(JSON.stringify(gateway.inputs[0])).toContain("awarded to Acme");
    const ev = db.select().from(workflow_events).all().find((e) => e.event_type === "outcome.notes_read")!;
    expect(JSON.stringify(ev.metadata)).not.toContain("Thank you for your proposal");
  });

  it("drops a winner the text never names and themes on a win", async () => {
    const { db, rfp_id } = setup();
    const r = await readOutcomeNotes(db, reader(read({ final_outcome: "won", awarded_to: "Globex", loss_themes: ["price"] })), { rfp_id, text: NOTICE, actor_id: "nikki.parker", correlation_id: "c" });
    expect(r.ok && r.proposal).toMatchObject({ awarded_to: null, loss_themes: [] });
    expect(await readOutcomeNotes(db, reader(read()), { rfp_id, text: "too short", actor_id: "n", correlation_id: "c" })).toMatchObject({ ok: false });
  });

  it("offers each part until a person records it", async () => {
    const { db, rfp_id, security, pricing } = setup();
    await readOutcomeNotes(db, reader(read({ answer_marks: [{ requirement_id: security, mark: "reuse", note: "" }, { requirement_id: pricing, mark: "rework", note: "Too high." }] })), { rfp_id, text: NOTICE, actor_id: "nikki.parker", correlation_id: "c" });
    let p = pendingNotes(db, rfp_id)!;
    expect([p.outcome, p.debrief, p.marks.size]).toEqual([true, true, 2]);

    await new Promise((r) => setTimeout(r, 5));
    recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", confirmed_by: "nikki.parker" });
    markAnswer(db, { rfp_id, requirement_id: security, mark: "reuse", marked_by: "nikki.parker" });
    p = pendingNotes(db, rfp_id)!;
    expect([p.outcome, p.debrief, [...p.marks.keys()]]).toEqual([false, true, [pricing]]);

    recordDebrief(db, { rfp_id, what_worked: "Security.", recorded_by: "nikki.parker" });
    markAnswer(db, { rfp_id, requirement_id: pricing, mark: "rework", note: "Too high.", marked_by: "nikki.parker" });
    expect(pendingNotes(db, rfp_id)).toBeNull();
  });
});
