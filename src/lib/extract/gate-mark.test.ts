import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { decideGate } from "./gates";
import { madeByPerson, markGate, PERSON_MADE_RATIONALE, personGatedRows, setGateCategory, unmarkGate } from "./gate-mark";
import { requirementsView } from "./requirements-view";
import { touchedRequirementIds } from "./reread";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Gate test", issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get();
  const row = (ordinal: number, kind: "question" | "instruction" | "heading" | "boilerplate", category = "staffing") =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, source_label: `${ordinal + 1}`, category, kind, heading_level: kind === "heading" ? 1 : null, mandatory_level: "requested", requirement_text: `Row ${ordinal} words long enough to read.`, normalized_requirement: `Row ${ordinal}` })
      .returning()
      .get();
  return { db, rfp_id: rfp.rfp_id, question: row(0, "question"), instruction: row(1, "instruction", "compliance"), heading: row(2, "heading") };
}

const gateOf = (db: ReturnType<typeof openDb>, id: string) => db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, id)).get();

describe("markGate (D-209)", () => {
  it("makes a question an open gate with no suggestion, in the row's own category, under the person's name", () => {
    const { db, rfp_id, question } = setup();
    const r = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(gateOf(db, question.requirement_id)).toMatchObject({ gate_category: "staffing", system_classification: "unresolved", system_rationale: PERSON_MADE_RATIONALE, final_disposition: "unresolved", decided_by: null, ai_run_id: null });
    const made = madeByPerson(db, rfp_id).get(r.gate_id!);
    expect(made).toMatchObject({ by: NIKKI, via: "row" });
    // The page says who made it, and that it can come off.
    const view = requirementsView(db, rfp_id).rows.find((x) => x.id === question.requirement_id)!;
    expect(view.gate).toMatchObject({ made_by: { via: "row" }, removable: true });
  });

  it("takes a category picked from the list, and refuses one off it", () => {
    const { db, rfp_id, question } = setup();
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, gate_category: "made_up", actor_id: NIKKI })).toMatchObject({ ok: false, message: "Pick a category from the list." });
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, gate_category: "insurance", actor_id: NIKKI }).ok).toBe(true);
    expect(gateOf(db, question.requirement_id)?.gate_category).toBe("insurance");
  });

  it("refuses a heading, a row that is already a gate, and no actor", () => {
    const { db, rfp_id, question, heading } = setup();
    expect(markGate(db, { rfp_id, requirement_id: heading.requirement_id, actor_id: NIKKI }).ok).toBe(false);
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: "" }).ok).toBe(false);
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI }).ok).toBe(true);
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI }).message).toMatch(/already a gate/);
    expect(db.select().from(requirement_gates).all()).toHaveLength(1);
  });

  it("counts a person-made gate's row as worked on, so Read again keeps it", () => {
    const { db, rfp_id, instruction } = setup();
    markGate(db, { rfp_id, requirement_id: instruction.requirement_id, actor_id: NIKKI });
    expect(personGatedRows(db, rfp_id)).toEqual([instruction.requirement_id]);
    expect(touchedRequirementIds(db, rfp_id).has(instruction.requirement_id)).toBe(true);
  });
});

describe("unmarkGate (D-209)", () => {
  it("takes a person-made gate off while nobody has decided it, and the record keeps both events", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    expect(unmarkGate(db, { rfp_id, gate_id: gate_id!, actor_id: NIKKI }).ok).toBe(true);
    expect(gateOf(db, question.requirement_id)).toBeUndefined();
    const types = db.select().from(workflow_events).all().map((e) => e.event_type);
    expect(types).toEqual(expect.arrayContaining(["requirement_gate.added", "requirement_gate.removed"]));
  });

  it("refuses once someone decided it, and on a gate the system suggested", () => {
    const { db, rfp_id, question, instruction } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    decideGate(db, { gate_id: gate_id!, final_disposition: "pass", decided_by: NIKKI, notes: "Licensed." });
    expect(unmarkGate(db, { rfp_id, gate_id: gate_id!, actor_id: NIKKI }).message).toMatch(/decided/);
    const system = db
      .insert(requirement_gates)
      .values({ rfp_id, requirement_id: instruction.requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Held.", confidence: 0.8, ai_run_id: "run-1" })
      .returning()
      .get();
    expect(unmarkGate(db, { rfp_id, gate_id: system.gate_id, actor_id: NIKKI }).message).toMatch(/Not a gate/);
    expect(gateOf(db, instruction.requirement_id)).toBeDefined();
  });
});

describe("setGateCategory (D-209)", () => {
  it("changes any gate's category to one on the list, and says when nothing changed", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "security", actor_id: NIKKI }).ok).toBe(true);
    expect(gateOf(db, question.requirement_id)?.gate_category).toBe("security");
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "security", actor_id: NIKKI }).ok).toBe(false);
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "nonsense", actor_id: NIKKI }).ok).toBe(false);
  });

  it("keeps the category of a gate someone decided", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    decideGate(db, { gate_id: gate_id!, final_disposition: "pass", decided_by: NIKKI, notes: "Licensed." });
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "security", actor_id: NIKKI }).message).toMatch(/decided/);
    expect(gateOf(db, question.requirement_id)?.gate_category).not.toBe("security");
  });
});
