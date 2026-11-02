import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { decideGate } from "./gates";
import { GATE_REVERSERS, madeByPerson, markGate, PERSON_MADE_RATIONALE, personGatedRows, setGateCategory, unmarkGate } from "./gate-mark";
import { NOT_GATEABLE } from "./gateable";
import { gateMarkPreview } from "./requirement-previews";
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

/** What a preview card says, or undefined when it refuses. */
const says = (p: ReturnType<typeof gateMarkPreview>) => ("says" in p ? p.says : undefined);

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
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, gate_category: "made_up", actor_id: NIKKI })).toMatchObject({ ok: false, message: "Choose a category from the list." });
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

  it("makes boilerplate a gate and leaves it boilerplate (D-284), on the page and through Ask's preview", () => {
    const { db, rfp_id } = setup();
    const terms = db
      .insert(requirements)
      .values({ rfp_id, ordinal: 3, source_label: "4", category: "legal", kind: "boilerplate", mandatory_level: "informational", requirement_text: "The Contractor shall indemnify the State against all claims.", normalized_requirement: "Indemnify the State" })
      .returning()
      .get();
    expect(says(gateMarkPreview(db, { rfp_id, requirement_id: terms.requirement_id }))).toMatch(/^Make 4 a gate/);
    const r = markGate(db, { rfp_id, requirement_id: terms.requirement_id, actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(gateOf(db, terms.requirement_id)).toMatchObject({ gate_category: "legal", final_disposition: "unresolved" });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, terms.requirement_id)).get()).toMatchObject({ kind: "boilerplate", mandatory_level: "informational" });
    const view = requirementsView(db, rfp_id);
    expect(view.rows.find((x) => x.id === terms.requirement_id)).toMatchObject({ kind: "boilerplate", gate: { made_by: { via: "row" }, removable: true } });
    expect(view.facts).toMatchObject({ gates: 1, unresolved: 1 });
  });

  it("refuses a heading in a sentence, the same on the page and through Ask", () => {
    const { db, rfp_id, heading } = setup();
    expect(markGate(db, { rfp_id, requirement_id: heading.requirement_id, actor_id: NIKKI }).message).toBe(NOT_GATEABLE);
    expect(gateMarkPreview(db, { rfp_id, requirement_id: heading.requirement_id })).toMatchObject({ ok: false, message: NOT_GATEABLE });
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

  it("names Staffing as HR and staffing, with HR in capitals (D-314)", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, gate_category: "security", actor_id: NIKKI });
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "staffing", actor_id: NIKKI }).message).toBe("The gate's category is now HR and staffing.");
    expect(gateOf(db, question.requirement_id)?.gate_category).toBe("staffing");
  });

  it("keeps the category of a gate someone decided", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    decideGate(db, { gate_id: gate_id!, final_disposition: "pass", decided_by: NIKKI, notes: "Licensed." });
    expect(setGateCategory(db, { rfp_id, gate_id: gate_id!, gate_category: "security", actor_id: NIKKI }).message).toMatch(/decided/);
    expect(gateOf(db, question.requirement_id)?.gate_category).not.toBe("security");
  });
});

describe("Make a gate on a row recorded Not a gate (D-240)", () => {
  const systemGate = (db: ReturnType<typeof openDb>, rfp_id: string, requirement_id: string) =>
    db
      .insert(requirement_gates)
      .values({ rfp_id, requirement_id, gate_category: "submission_condition", system_classification: "unresolved", system_rationale: "Mandatory pricing accuracy.", confidence: 0.7, ai_run_id: "run-1" })
      .returning()
      .get();

  it("opens the system's gate again, clears the decision, keeps it on the record, and leaves the system's reasons", () => {
    const { db, rfp_id, instruction } = setup();
    const g = systemGate(db, rfp_id, instruction.requirement_id);
    decideGate(db, { gate_id: g.gate_id, final_disposition: "not_a_gate", decided_by: NIKKI, notes: "Doesn't require SME input" });
    expect(says(gateMarkPreview(db, { rfp_id, requirement_id: instruction.requirement_id }))).toMatch(/a gate again in submission/);

    const r = markGate(db, { rfp_id, requirement_id: instruction.requirement_id, actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, gate_id: g.gate_id, reopened: true });
    expect(r.message).toMatch(/a gate again/);
    expect(db.select().from(requirement_gates).all()).toHaveLength(1);
    expect(gateOf(db, instruction.requirement_id)).toMatchObject({ final_disposition: "unresolved", decided_by: null, decided_at: null, decision_notes: null, gate_category: "submission_condition", ai_run_id: "run-1" });
    const added = db.select().from(workflow_events).all().find((e) => e.event_type === "requirement_gate.added")!;
    expect(added).toMatchObject({ previous_state: "not_a_gate", new_state: "unresolved", actor_id: NIKKI });
    expect((added.metadata as { reopened: { decision_notes: string } }).reopened.decision_notes).toBe("Doesn't require SME input");
    // Still the system's gate: no "made by", it can't be taken off, and its category can change now it is open.
    const view = requirementsView(db, rfp_id).rows.find((x) => x.id === instruction.requirement_id)!;
    expect(view.gate).toMatchObject({ made_by: null, removable: false, recategorizable: true, disposition: "unresolved" });
    // It is a gate now, so a second press refuses.
    expect(markGate(db, { rfp_id, requirement_id: instruction.requirement_id, actor_id: NIKKI }).message).toMatch(/already a gate/);
  });

  it("takes a picked category, and still refuses a gate decided any other way", () => {
    const { db, rfp_id, question, instruction } = setup();
    const g = systemGate(db, rfp_id, instruction.requirement_id);
    decideGate(db, { gate_id: g.gate_id, final_disposition: "not_a_gate", decided_by: NIKKI, notes: "No." });
    expect(markGate(db, { rfp_id, requirement_id: instruction.requirement_id, gate_category: "made_up", actor_id: NIKKI }).ok).toBe(false);
    expect(markGate(db, { rfp_id, requirement_id: instruction.requirement_id, gate_category: "insurance", actor_id: NIKKI }).ok).toBe(true);
    expect(gateOf(db, instruction.requirement_id)?.gate_category).toBe("insurance");

    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    decideGate(db, { gate_id: gate_id!, final_disposition: "pass", decided_by: NIKKI, notes: "Licensed." });
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI }).message).toMatch(/already a gate/);
    expect(says(gateMarkPreview(db, { rfp_id, requirement_id: question.requirement_id }))).toBeUndefined();
  });

  it("keeps who made a person-made gate when it opens again", () => {
    const { db, rfp_id, question } = setup();
    const { gate_id } = markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: NIKKI });
    decideGate(db, { gate_id: gate_id!, final_disposition: "not_a_gate", decided_by: NIKKI, notes: "No." });
    expect(markGate(db, { rfp_id, requirement_id: question.requirement_id, actor_id: "someone.else" }).ok).toBe(true);
    expect(madeByPerson(db, rfp_id).get(gate_id!)).toMatchObject({ by: NIKKI, via: "row" });
  });

  it("Undo puts the Not a gate decision back while the gate is still open", () => {
    const { db, rfp_id, instruction } = setup();
    const g = systemGate(db, rfp_id, instruction.requirement_id);
    decideGate(db, { gate_id: g.gate_id, final_disposition: "not_a_gate", decided_by: NIKKI, notes: "Doesn't require SME input" });
    const before = gateOf(db, instruction.requirement_id)!;
    markGate(db, { rfp_id, requirement_id: instruction.requirement_id, actor_id: NIKKI });
    const added = db.select().from(workflow_events).all().find((e) => e.event_type === "requirement_gate.added")!;
    const by = { principal: { person_id: "p-nikki", actor_id: NIKKI, role: "writer" as const, via: "ask" as const, correlation_id: "undo-1" }, undoes_turn: "turn-1" };
    expect(GATE_REVERSERS["requirement_gate.added"](db, added, by)).toEqual({ ok: true });
    expect(gateOf(db, instruction.requirement_id)).toEqual(before);
  });
});
