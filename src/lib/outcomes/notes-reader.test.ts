import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { recordOutcome } from "@/lib/export/submission";
import { editDebrief, markAnswer, recordDebrief } from "./outcomes";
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

function reader(result: Record<string, unknown>, jev?: { choice: string; probability: number }): AiGateway & { inputs: unknown[] } {
  const inputs: unknown[] = [];
  return {
    inputs,
    async generate<I, O>(task: AiTask<I, O>, input: I) {
      inputs.push(input);
      return { ai_run_id: "stub", output: { status: "ok", failure: null, result } as O, provenance: { task_id: task.id } as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } };
    },
    async judge() {
      if (!jev) throw new Error("no judge here");
      return { adapter: "typesafe", calibrated: true, answers: [{ kind: "choice", id: "result", choice: jev.choice, probabilities: { [jev.choice]: jev.probability } }], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "j" };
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
  award_value: null,
  award_price: null,
  award_bidders: null,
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

  it("takes the result from Jev when Jev is sure, and from the written read otherwise (Jev audit step 9)", async () => {
    const { db, rfp_id } = setup();
    const go = async (jev?: { choice: string; probability: number }) => {
      const r = await readOutcomeNotes(db, reader(read({ final_outcome: "won", loss_themes: [] }), jev), { rfp_id, text: NOTICE, actor_id: "nikki.parker", correlation_id: "c" });
      return r.ok ? r.proposal.final_outcome : r.error;
    };
    expect(await go({ choice: "lost", probability: 0.98 })).toBe("lost");
    expect(await go({ choice: "unknown", probability: 0.9 })).toBeNull();
    expect(await go({ choice: "lost", probability: 0.5 })).toBe("won");
    expect(await go()).toBe("won");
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

describe("award details on the debrief (D-194 3c)", () => {
  const TAB = "Bid tabulation, RFP 26-114. Transworld Systems 18% contingency. TSI 21%. Acme 24%. Globex 26%. Estimated contract value $1.2M over 3 years.";

  it("reads the award a tabulation states, and keeps no figure the text doesn't have", async () => {
    const { db, rfp_id } = setup();
    const r = await readOutcomeNotes(db, reader(read({ award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 4 })), { rfp_id, text: TAB, actor_id: "nikki.parker", correlation_id: "c" });
    expect(r.ok && r.proposal).toMatchObject({ award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 4 });
    const made = await readOutcomeNotes(db, reader(read({ award_value: "$7M", award_price: "about a fifth", award_bidders: 400 })), { rfp_id, text: TAB, actor_id: "nikki.parker", correlation_id: "c" });
    expect(made.ok && made.proposal).toMatchObject({ award_value: null, award_price: null, award_bidders: null });
  });

  it("records the award with the read it came from; typed details name none; an award alone is a debrief", async () => {
    const { db, rfp_id } = setup();
    recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", confirmed_by: "nikki.parker" });
    expect(recordDebrief(db, { rfp_id, recorded_by: "nikki.parker" })).toMatchObject({ ok: false, error: "Write what worked, what to change, or the award." });
    expect(recordDebrief(db, { rfp_id, award_bidders: 0, recorded_by: "nikki.parker" })).toMatchObject({ ok: false });
    const typed = recordDebrief(db, { rfp_id, award_price: " 18% contingency ", award_bidders: 4, recorded_by: "nikki.parker" });
    expect(typed.ok && typed.value).toMatchObject({ award_price: "18% contingency", award_bidders: 4, award_value: null, award_source_event_id: null });

    await readOutcomeNotes(db, reader(read({ award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 4 })), { rfp_id, text: TAB, actor_id: "nikki.parker", correlation_id: "c" });
    const read_ev = db.select().from(workflow_events).all().find((e) => e.event_type === "outcome.notes_read")!;
    const from = recordDebrief(db, { rfp_id, awarded_to: "Transworld Systems", award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 4, recorded_by: "nikki.parker" });
    if (!from.ok) throw new Error(from.error);
    expect(from.value.award_source_event_id).toBe(read_ev.event_id);

    // Corrected in a part, it still names the read; retyped in every part, it names none.
    const fixed = editDebrief(db, { rfp_id, debrief_id: from.value.debrief_id, awarded_to: "Transworld Systems", award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 5, actor_id: "nikki.parker" });
    expect(fixed.ok && fixed.value.award_source_event_id).toBe(read_ev.event_id);
    const retyped = editDebrief(db, { rfp_id, debrief_id: from.value.debrief_id, awarded_to: "Transworld Systems", award_value: "$1.3M", award_price: "19%", award_bidders: 5, actor_id: "nikki.parker" });
    expect(retyped.ok && retyped.value.award_source_event_id).toBeNull();
  });
});

describe("the award in the words other pages use (D-194 3c)", () => {
  it("reads price first, and says who won at what", async () => {
    const { awardLine, awardedPhrase } = await import("./outcomes");
    expect(awardLine({ award_value: "$1.2M over 3 years", award_price: "18% contingency", award_bidders: 4 })).toBe("18% contingency · $1.2M over 3 years · 4 bidders");
    expect(awardLine({ award_value: null, award_price: null, award_bidders: 1 })).toBe("1 bidder");
    expect(awardLine({ award_value: null, award_price: null, award_bidders: null })).toBeNull();
    expect(awardedPhrase("Transworld", "18% contingency")).toBe("awarded to Transworld at 18% contingency");
    expect(awardedPhrase(null, "18%")).toBe("awarded at 18%");
    expect(awardedPhrase(null, null)).toBeNull();
  });
});
