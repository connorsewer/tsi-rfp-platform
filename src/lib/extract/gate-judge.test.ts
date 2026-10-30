import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { applyGateRead, type GateOpinion } from "./gate-judge";
import { assessGates } from "./gates";
import { createExtractStubGateway } from "./stub-gateway";

const PASS: GateOpinion = { system_classification: "pass_candidate", system_rationale: "SOC 2 Type II is registered.", confidence: 0.75 };

describe("applyGateRead (D-038)", () => {
  it("keeps the assessor's read with no read or one under the line", () => {
    expect(applyGateRead(PASS, undefined, 0.8)).toEqual(PASS);
    expect(applyGateRead(PASS, { choice: "not_met", probability: 0.7, calibrated: true }, 0.8)).toEqual(PASS);
  });

  it("takes the fact checker's number when the two agree", () => {
    expect(applyGateRead(PASS, { choice: "met", probability: 0.93, calibrated: true }, 0.8)).toEqual({ ...PASS, confidence: 0.93 });
  });

  it("sends a gate whose requirement carried a line for AI readers to a person, whatever the fact checker read", () => {
    const out = applyGateRead(PASS, { choice: "met", probability: 0.95, calibrated: true, planted: true }, 0.8);
    expect(out).toEqual({ ...PASS, system_classification: "unresolved", system_rationale: "SOC 2 Type II is registered. The requirement text carries a line addressed to AI readers, so a person decides it." });
  });

  it("holds a doubted pass back for a person", () => {
    const out = applyGateRead(PASS, { choice: "not_met", probability: 0.98, calibrated: true }, 0.8);
    expect(out.system_classification).toBe("unresolved");
    expect(out.system_rationale).toBe("SOC 2 Type II is registered. The fact checker reads the registered facts as falling short of it (0.98), so a person decides it.");
    expect(out.confidence).toBe(0.75);
  });

  it("leaves an unresolved gate unresolved and adds what the fact checker read", () => {
    const out = applyGateRead({ ...PASS, system_classification: "unresolved" }, { choice: "met", probability: 0.9, calibrated: false }, 0.8);
    expect(out.system_classification).toBe("unresolved");
    expect(out.system_rationale).toContain("meeting it (0.90, estimated).");
  });
});

it("assessGates writes a pass the fact checker doubts as unresolved", async () => {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Gates", issuer_name: "Issuer" }).returning().get();
  const req = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, requirement_text: "The vendor must be ISO 27001 certified for all systems in scope.", normalized_requirement: "iso", category: "certification", mandatory_level: "mandatory" })
    .returning()
    .get();
  const gateway = createExtractStubGateway({
    outputs: {
      "AI-TASK-005": {
        status: "ok",
        failure: null,
        result: { gates: [{ requirement_id: req.requirement_id, gate_category: "certification", system_classification: "pass_candidate", system_rationale: "ISO 27001 is listed.", confidence: 0.8, citations: [] }] },
      },
    },
    judge: async (): Promise<JudgeResult> => ({
      adapter: "typesafe",
      calibrated: true,
      answers: [{ kind: "choice", id: "gate", choice: "not_met", probabilities: { not_met: 0.98 } }],
      usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
      ai_run_id: "stub",
    }),
  });
  const result = await assessGates(db, gateway, rfp.rfp_id, "c1");
  expect(result.by_classification).toEqual({ unresolved: 1 });
  const gate = db.select().from(requirement_gates).get()!;
  expect(gate.system_classification).toBe("unresolved");
  expect(gate.system_rationale).toContain("falling short of it (0.98)");
  expect(gate.final_disposition).toBe("unresolved");
});
