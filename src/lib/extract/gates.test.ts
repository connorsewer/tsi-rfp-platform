import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { assessGates, decideGate, isGateCandidate } from "./gates";
import { markGate } from "./gate-mark";
import { createExtractStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Gates test", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

function addRequirement(db: Db, rfp_id: string, opts: { text: string; category: string; mandatory_level?: "mandatory" | "scored" | "unknown"; kind?: "question" | "instruction" }) {
  return db
    .insert(requirements)
    .values({
      rfp_id,
      requirement_text: opts.text,
      normalized_requirement: opts.text.toLowerCase(),
      category: opts.category,
      mandatory_level: opts.mandatory_level ?? "mandatory",
      kind: opts.kind ?? "question",
    })
    .returning()
    .get().requirement_id;
}

describe("assessGates", () => {
  it("only considers mandatory or unknown requirements in a gate category, and writes every gate unresolved", async () => {
    const { db, rfp_id } = setup();
    const insurance = addRequirement(db, rfp_id, { text: "The proponent must carry $5M in liability cover.", category: "insurance" });
    addRequirement(db, rfp_id, { text: "Proprietary and Confidential 13", category: "security" }); // a footer, never a gate
    addRequirement(db, rfp_id, { text: "Describe your reporting.", category: "reporting" }); // not a gate category
    addRequirement(db, rfp_id, { text: "Hold SOC 2 Type II.", category: "security", mandatory_level: "scored" }); // not mandatory

    // A model that tries to hand back a final disposition: the field is not in the
    // schema and nothing here reads one, so it cannot reach the row.
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-005": {
          status: "ok",
          failure: null,
          result: {
            gates: [
              { requirement_id: insurance, gate_category: "insurance", system_classification: "likely_fail_candidate", system_rationale: "No evidence of $5M cover.", confidence: 0.6, citations: [], final_disposition: "fail" },
              { requirement_id: "made-up-id", gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Invented requirement.", confidence: 0.9, citations: [] },
            ],
          },
        },
      },
    });

    const result = await assessGates(db, gateway, rfp_id, "c1");

    expect(result.candidates).toBe(1);
    expect(result.gates_written).toBe(1);
    const gates = db.select().from(requirement_gates).all();
    expect(gates).toHaveLength(1);
    expect(gates[0].final_disposition).toBe("unresolved");
    expect(gates[0].system_classification).toBe("likely_fail_candidate");
    expect(gates[0].decided_by).toBeNull();
  });
});

describe("one gate per requirement", () => {
  it("keeps the gate a person marked while the model was reading, and writes no second one", async () => {
    const { db, rfp_id } = setup();
    const id = addRequirement(db, rfp_id, { text: "The proponent must carry $5M in liability cover.", category: "insurance" });
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-005": { status: "ok", failure: null, result: { gates: [{ requirement_id: id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Cover on file.", confidence: 0.9, citations: [] }] } },
      },
      judge: async () => {
        // The person's mark lands between the model's answer and the write.
        db.insert(requirement_gates).values({ rfp_id, requirement_id: id, gate_category: "insurance", system_classification: "unresolved", system_rationale: "Marked by a person.", confidence: 0 }).run();
        throw new Error("Jev unavailable");
      },
    });

    const result = await assessGates(db, gateway, rfp_id, "c1");

    expect(result.gates_written).toBe(0);
    const gates = db.select().from(requirement_gates).all();
    expect(gates).toHaveLength(1);
    expect(gates[0].system_rationale).toBe("Marked by a person.");
  });
});

describe("assessGates: a gate the assessor shrugged at", () => {
  async function written(read: { choice: string; p: number } | null) {
    const { db, rfp_id } = setup();
    const id = addRequirement(db, rfp_id, { text: "The proponent must hold a Texas collection agency license.", category: "licensing" });
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-005": { status: "ok", failure: null, result: { gates: [{ requirement_id: id, gate_category: "licensing", system_classification: "unresolved", system_rationale: "Not sure.", confidence: 0.3, citations: [] }] } },
      },
      judge: async () => {
        if (!read) throw new Error("Jev unavailable");
        return { adapter: "typesafe", calibrated: true, answers: [{ kind: "choice", id: "gate", choice: read.choice, probabilities: { [read.choice]: read.p } }], usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 }, ai_run_id: "j" };
      },
    });
    return (await assessGates(db, gateway, rfp_id, "c")).gates_written;
  }

  it("is kept for a person when Jev reads the facts as settling it", async () => {
    expect(await written({ choice: "not_met", p: 0.95 })).toBe(1);
  });

  it("is dropped when Jev can't settle it either, or can't read it", async () => {
    expect(await written({ choice: "not_evidenced", p: 0.95 })).toBe(0);
    expect(await written({ choice: "met", p: 0.4 })).toBe(0);
    expect(await written(null)).toBe(0);
  });
});

describe("assessGates re-run", () => {
  it("skips requirements that already carry a gate, so a decided gate survives a second run", async () => {
    const { db, rfp_id } = setup();
    const requirement_id = addRequirement(db, rfp_id, { text: "The proponent must carry $5M in liability cover.", category: "insurance" });
    await assessGates(db, createExtractStubGateway(), rfp_id, "c1");
    const gate = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, requirement_id)).get()!;
    decideGate(db, { gate_id: gate.gate_id, final_disposition: "pass", decided_by: "nikki.parker" });

    const again = await assessGates(db, createExtractStubGateway(), rfp_id, "c2");

    expect(again.status).toBe("skipped");
    const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all();
    expect(gates).toHaveLength(1);
    expect(gates[0].final_disposition).toBe("pass");
  });
});

describe("decideGate", () => {
  it("is the only writer of final_disposition and records the actor", async () => {
    const { db, rfp_id } = setup();
    const requirement_id = addRequirement(db, rfp_id, { text: "The proponent must carry $5M in liability cover.", category: "insurance" });
    await assessGates(db, createExtractStubGateway(), rfp_id, "c1");
    const gate = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, requirement_id)).get()!;

    const result = decideGate(db, { gate_id: gate.gate_id, final_disposition: "exception_approved", decided_by: "nikki.parker", notes: "Broker confirmed a rider." });

    expect(result.ok).toBe(true);
    expect(result.previous).toBe("unresolved");
    const decided = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, gate.gate_id)).get()!;
    expect(decided.final_disposition).toBe("exception_approved");
    expect(decided.decided_by).toBe("nikki.parker");
    expect(decided.decision_notes).toBe("Broker confirmed a rider.");
    const event = db.select().from(workflow_events).all().find((e) => e.event_type === "requirement_gate.disposition_recorded")!;
    expect(event.actor_type).toBe("user");
    expect(event.new_state).toBe("exception_approved");
  });

  it("refuses a disposition with no actor", () => {
    const { db } = setup();
    expect(decideGate(db, { gate_id: "any", final_disposition: "pass", decided_by: " " }).ok).toBe(false);
  });
});

describe("a date or a portal step is never a gate", () => {
  const row = (kind: string, category: string, requirement_text: string) => ({ kind, category, requirement_text, mandatory_level: "mandatory" });
  it("keeps instructions about how to bid out, and the ones about what TSI must hold in", () => {
    expect(isGateCandidate(row("instruction", "submission_condition", "Questions Due Date: all questions must be submitted by October 3, 2026 at 2:00 PM."))).toBe(false);
    expect(isGateCandidate(row("instruction", "contractual", "Payment terms are net 40 days from receipt of a correct invoice by the University."))).toBe(false);
    expect(isGateCandidate(row("instruction", "licensing", "The Proposer shall be responsible to obtain and maintain all permits and licenses."))).toBe(true);
    expect(isGateCandidate(row("instruction", "submission", "A bid bond of five percent of the proposal amount must accompany each proposal."))).toBe(true);
    expect(isGateCandidate(row("instruction", "geography", "The Contractor must maintain an office located within the State of Florida."))).toBe(true);
    expect(isGateCandidate(row("instruction", "staffing", "Key personnel must hold a current collection agency manager certificate."))).toBe(true);
    expect(isGateCandidate(row("question", "submission_condition", "Vendor acknowledges and accepts the ITN conditions set out in this section."))).toBe(true);
  });

  it("takes back a suggested gate on a row that is no longer a candidate, and never one a person decided", async () => {
    const { db, rfp_id } = setup();
    const date = addRequirement(db, rfp_id, { text: "Bid opening will be held on October 20, 2026 at 3:00 PM in the purchasing office.", category: "submission_condition", kind: "instruction" });
    const term = addRequirement(db, rfp_id, { text: "The contract term is three years with two optional one year renewals.", category: "contractual", kind: "instruction" });
    const gate = (requirement_id: string, decided: boolean) =>
      db.insert(requirement_gates).values({ rfp_id, requirement_id, gate_category: "submission_condition", system_classification: "unresolved", system_rationale: "Suggested.", confidence: 0.6, ...(decided ? { final_disposition: "pass", decided_by: "someone", decided_at: "2026-10-14T00:00:00Z" } : {}) }).run();
    gate(date, false);
    gate(term, true);

    await assessGates(db, createExtractStubGateway({}), rfp_id, "c");

    const left = db.select().from(requirement_gates).all();
    expect(left.map((g) => g.requirement_id)).toEqual([term]);
  });

  it("keeps a gate a person made on a row that is no longer a candidate, decided or not", async () => {
    const { db, rfp_id } = setup();
    const conflicts = addRequirement(db, rfp_id, { text: "All proposers must disclose any University employee who owns five percent or more of the firm.", category: "compliance", kind: "instruction" });
    expect(markGate(db, { rfp_id, requirement_id: conflicts, gate_category: "compliance", actor_id: "nikki.parker" }).ok).toBe(true);

    await assessGates(db, createExtractStubGateway({}), rfp_id, "c");

    expect(db.select().from(requirement_gates).all().map((g) => g.requirement_id)).toEqual([conflicts]);
  });
});
