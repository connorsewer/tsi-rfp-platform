import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { activeDepartments } from "@/lib/people/departments";
import { changeRequirementCategories } from "./edit";
import { markGate, personGatedRows } from "./gate-mark";
import { reverseGateGroup, setGateGroups, undoGateGroups } from "./gate-group-set";
import { exportGates } from "./gates-export";
import { gateGroupPreview } from "./requirement-previews";

/**
 * D-584 day-one test: a gate has one group, chosen by a person, and every reader shows that group. A category or
 * Expert change never moves a chosen group; a gate nobody chose for shows Signet's suggestion, marked suggested.
 */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "writer.one", name: "Writer One" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Example County", lifecycle_state: "package_ready" }).returning().get();
  const row = (ordinal: number, category: string) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: `${ordinal}`, category, kind: "instruction", mandatory_level: "mandatory", requirement_text: `Row ${ordinal}: the vendor will keep invented records safe.`, normalized_requirement: `Row ${ordinal}` }).returning().get();
  const dept = (key: string) => activeDepartments(db).find((d) => d.key === key)!;
  return { db, rfp_id: rfp.rfp_id, a: row(1, "security"), b: row(2, "security"), c: row(3, "pricing"), dept };
}

const gate = (db: ReturnType<typeof openDb>, requirement_id: string) => db.select().from(S.requirement_gates).where(eq(S.requirement_gates.requirement_id, requirement_id)).get()!;
const cell = (db: ReturnType<typeof openDb>, rfp_id: string, label: string) => exportGates(db, rfp_id).find((g) => g.reference === label)!.group_words;

describe("one group per gate (D-584)", () => {
  it("keeps the group chosen at Make a gate, whatever the row's category or Expert later says", () => {
    const { db, rfp_id, a, b, dept } = setup();
    expect(markGate(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "writer.one", department_id: dept("finance").department_id }).ok).toBe(true);
    expect(markGate(db, { rfp_id, requirement_id: b.requirement_id, actor_id: "writer.one" }).ok).toBe(true);
    expect(gate(db, a.requirement_id)).toMatchObject({ department_id: dept("finance").department_id, department_set_by: "writer.one" });
    expect(cell(db, rfp_id, "1")).toBe("Finance");
    expect(cell(db, rfp_id, "2")).toBe("IT (suggested)");

    changeRequirementCategories(db, { rfp_id, requirement_ids: [a.requirement_id, b.requirement_id], category: "staffing", actor_id: "writer.one" });
    db.update(S.requirements).set({ expert_department_id: dept("compliance").department_id, expert_set_by: "writer.one" }).where(eq(S.requirements.requirement_id, a.requirement_id)).run();
    // The chosen group stays; the suggestion follows the row, and says so.
    expect(cell(db, rfp_id, "1")).toBe("Finance");
    expect(cell(db, rfp_id, "2")).toBe("HR (suggested)");
  });

  it("sets the group of many gates in one batch, counts only the ones that change, and Undo puts each back", () => {
    const { db, rfp_id, a, b, dept } = setup();
    markGate(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "writer.one", department_id: dept("hr").department_id });
    markGate(db, { rfp_id, requirement_id: b.requirement_id, actor_id: "writer.one" });
    const ids = [gate(db, a.requirement_id).gate_id, gate(db, b.requirement_id).gate_id];
    const r = setGateGroups(db, { rfp_id, gate_ids: ids, department_id: dept("hr").department_id, actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 1 });
    expect(r.ok && r.message).toBe("Department HR for 1 gate. 1 was in HR already.");
    expect(cell(db, rfp_id, "2")).toBe("HR");

    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "requirement_gate.group_set")).all();
    expect(events).toHaveLength(1);
    const back = reverseGateGroup(db, events[0]!, { principal: { actor_id: "writer.one", correlation_id: "undo", via: "page" } as never, undoes_turn: "t" });
    expect(back.ok).toBe(true);
    expect(cell(db, rfp_id, "2")).toBe("IT (suggested)");
  });

  it("Undo on the toast puts back who chose the group before, and leaves a gate changed since as it is now", () => {
    const { db, rfp_id, a, b, dept } = setup();
    db.insert(S.people).values([{ person_id: "writer.two", name: "Writer Two" }]).run();
    markGate(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "writer.one", department_id: dept("finance").department_id });
    markGate(db, { rfp_id, requirement_id: b.requirement_id, actor_id: "writer.one", department_id: dept("finance").department_id });
    const before = gate(db, a.requirement_id);
    const ids = [before.gate_id, gate(db, b.requirement_id).gate_id];
    const r = setGateGroups(db, { rfp_id, gate_ids: ids, department_id: dept("it").department_id, actor_id: "writer.two" });
    if (!r.ok) throw new Error(r.message);
    // Someone else moves gate b again before Undo: that choice stays.
    setGateGroups(db, { rfp_id, gate_ids: [ids[1]!], department_id: dept("hr").department_id, actor_id: "writer.one" });
    const principal = { actor_id: "writer.two", correlation_id: "undo", via: "page" } as never;
    expect(undoGateGroups(db, principal, { rfp_id, batch: r.batch })).toMatchObject({ ok: true, message: "1 gate has its department back. 1 gate changed since, so it stays as it is now." });
    expect(gate(db, a.requirement_id)).toMatchObject({ department_id: dept("finance").department_id, department_set_by: "writer.one", department_set_at: before.department_set_at });
    expect(gate(db, b.requirement_id).department_id).toBe(dept("hr").department_id);
    expect(undoGateGroups(db, principal, { rfp_id, batch: "someone-else" })).toMatchObject({ ok: false });
  });

  it("does not count a gate recorded Not a gate as already in the group", () => {
    const { db, rfp_id, a, b, dept } = setup();
    markGate(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "writer.one" });
    markGate(db, { rfp_id, requirement_id: b.requirement_id, actor_id: "writer.one" });
    db.update(S.requirement_gates).set({ final_disposition: "not_a_gate" }).where(eq(S.requirement_gates.requirement_id, b.requirement_id)).run();
    const r = setGateGroups(db, { rfp_id, gate_ids: [gate(db, a.requirement_id).gate_id, gate(db, b.requirement_id).gate_id], department_id: dept("it").department_id, actor_id: "writer.one" });
    expect(r.ok && r.message).toBe("Department IT for 1 gate. 1 was left as it was: removed, or recorded Not a gate.");
  });

  it("keeps an archived group by name and refuses it as a new choice", () => {
    const { db, rfp_id, a, b, dept } = setup();
    const it_ = dept("it");
    markGate(db, { rfp_id, requirement_id: a.requirement_id, actor_id: "writer.one", department_id: it_.department_id });
    db.update(S.departments).set({ archived_at: new Date().toISOString() }).where(eq(S.departments.department_id, it_.department_id)).run();
    expect(cell(db, rfp_id, "1")).toBe("IT (archived)");
    expect(markGate(db, { rfp_id, requirement_id: b.requirement_id, actor_id: "writer.one", department_id: it_.department_id })).toMatchObject({ ok: false });
    expect(gateGroupPreview(db, { rfp_id, gate_ids: [gate(db, a.requirement_id).gate_id], department_id: it_.department_id })).toMatchObject({ ok: false });
  });

  it("counts a row whose gate group a person chose as worked on, so Read again keeps it", () => {
    const { db, rfp_id, c, dept } = setup();
    db.insert(S.requirement_gates).values({ rfp_id, requirement_id: c.requirement_id, gate_category: "pricing terms", system_classification: "unresolved", system_rationale: "Signet read it.", confidence: 0.6, ai_run_id: "run-1" }).run();
    expect(personGatedRows(db, rfp_id)).not.toContain(c.requirement_id);
    setGateGroups(db, { rfp_id, gate_ids: [gate(db, c.requirement_id).gate_id], department_id: dept("finance").department_id, actor_id: "writer.one" });
    expect(personGatedRows(db, rfp_id)).toContain(c.requirement_id);
  });
});
