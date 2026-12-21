import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { reverserOf } from "@/lib/actions/reversers";
import { openDb } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { startCount } from "@/lib/rfp/tab-counts";
import { FOR_PERSON_SHOWN, SUGGESTED_NOTE, recordSuggestedGates, startGates, unrecordSuggestedGates } from "./gate-suggested";
import { decideGate } from "./gates";

const JOANA: Principal = { person_id: "joana.neal", actor_id: "joana.neal", role: "writer", via: "button", correlation_id: "page-undo" };

function setup(suggested: number, others: number) {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Tolls", issuer_name: "An authority", lifecycle_state: "drafting" }).returning().get().rfp_id;
  let ordinal = 0;
  const gate = (classification: "pass_candidate" | "conditional_candidate") => {
    const text = `Requirement ${ordinal + 1}`;
    const requirement_id = db
      .insert(requirements)
      .values({ rfp_id, ordinal: ordinal++, source_label: `${ordinal}`, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [] })
      .returning()
      .get().requirement_id;
    return db.insert(requirement_gates).values({ rfp_id, requirement_id, gate_category: "license", system_classification: classification, system_rationale: "Signet read it.", confidence: 0.8 }).returning().get().gate_id;
  };
  const passes = Array.from({ length: suggested }, () => gate("pass_candidate"));
  const judged = Array.from({ length: others }, () => gate("conditional_candidate"));
  return { db, rfp_id, passes, judged };
}

const gateRow = (db: ReturnType<typeof openDb>, gate_id: string) => db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, gate_id)).get()!;

describe("Start's gates card (upload-to-draft P2b-2)", () => {
  it("lists Signet's suggestions and the gates for a person, 15 at most, and counts every open gate on Start", () => {
    const { db, rfp_id, passes, judged } = setup(3, FOR_PERSON_SHOWN + 2);
    decideGate(db, { gate_id: judged[0], final_disposition: "not_a_gate", decided_by: "neil.brooks", notes: "A heading." });
    const g = startGates(db, rfp_id);
    expect(g.suggested.map((r) => r.gate_id)).toEqual(passes);
    expect(g.forPerson).toHaveLength(FOR_PERSON_SHOWN);
    expect(g.forPersonTotal).toBe(FOR_PERSON_SHOWN + 1);
    expect(g.last).toBeNull();
    expect(startCount(db, rfp_id).gates).toBe(3 + FOR_PERSON_SHOWN + 1);
  });

  it("marks every suggested gate met in one press under the person's name, and the Start count drops by them", () => {
    const { db, rfp_id, passes } = setup(3, 1);
    expect(startCount(db, rfp_id).total).toBe(4);
    const r = recordSuggestedGates(db, { rfp_id, actor_id: "joana.neal" });
    expect(r).toMatchObject({ ok: true, message: "Marked 3 gates as met." });
    for (const id of passes) expect(gateRow(db, id)).toMatchObject({ final_disposition: "pass", decided_by: "joana.neal", decision_notes: SUGGESTED_NOTE });
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, r.batch!)).all();
    expect(events).toHaveLength(3);
    expect(events[0].metadata).toMatchObject({ source: "start_suggested", was: { decided_by: null, decided_at: null, decision_notes: null } });
    expect(startCount(db, rfp_id).total).toBe(1);
    const g = startGates(db, rfp_id);
    expect(g.suggested).toEqual([]);
    expect(g.last).toMatchObject({ batch: r.batch, marked: 3, by: "Joana Neal" });
  });

  it("refuses a gate Signet did not suggest, or one decided meanwhile, before any change", () => {
    const { db, rfp_id, passes, judged } = setup(2, 1);
    expect(recordSuggestedGates(db, { rfp_id, gate_ids: [passes[0], judged[0]], actor_id: "joana.neal" }).ok).toBe(false);
    decideGate(db, { gate_id: passes[1], final_disposition: "pass", decided_by: "neil.brooks", notes: "Checked." });
    expect(recordSuggestedGates(db, { rfp_id, gate_ids: passes, actor_id: "joana.neal" }).ok).toBe(false);
    expect(gateRow(db, passes[0]).final_disposition).toBe("unresolved");
  });

  it("Undo puts each gate back as it was, and a gate someone changed since stays as they set it", () => {
    const { db, rfp_id, passes } = setup(3, 0);
    const r = recordSuggestedGates(db, { rfp_id, actor_id: "joana.neal", notes: "Checked against the licence list." });
    decideGate(db, { gate_id: passes[1], final_disposition: "fail", decided_by: "neil.brooks", notes: "Not in two states." });
    const u = unrecordSuggestedGates(db, JOANA, { rfp_id, batch: r.batch! });
    expect(u).toEqual({ ok: true, message: "Took back 2 gates. 1 was changed since by Neil Brooks and stays as they set it." });
    expect(gateRow(db, passes[0])).toMatchObject({ final_disposition: "unresolved", decided_by: null, decided_at: null, decision_notes: null });
    expect(gateRow(db, passes[1])).toMatchObject({ final_disposition: "fail", decided_by: "neil.brooks" });
    expect(startGates(db, rfp_id).last).toBeNull();
    expect(unrecordSuggestedGates(db, JOANA, { rfp_id, batch: r.batch! })).toMatchObject({ ok: false });
  });

  it("the reverser takes only the press's own events, never a gate decided on its form or with a removed row", () => {
    const { db, rfp_id, passes } = setup(3, 0);
    decideGate(db, { gate_id: passes[0], final_disposition: "pass", decided_by: "neil.brooks", notes: "Checked." });
    decideGate(db, { gate_id: passes[1], final_disposition: "not_a_gate", decided_by: "neil.brooks", correlation_id: "gates-x", with_row: "r-1" });
    const r = recordSuggestedGates(db, { rfp_id, gate_ids: [passes[2]], actor_id: "joana.neal" });
    const all = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement_gate.disposition_recorded")).all() as WorkflowEventRow[];
    const taken = all.filter((e) => reverserOf(e));
    expect(taken.map((e) => e.correlation_id)).toEqual([r.batch]);
  });

  it("never marks a gate a person left Unresolved under their name; it is listed for a person", () => {
    const { db, rfp_id, passes } = setup(2, 0);
    decideGate(db, { gate_id: passes[0], final_disposition: "unresolved", decided_by: "neil.brooks", notes: "Waiting on the bond letter." });
    const g = startGates(db, rfp_id);
    expect(g.suggested.map((r) => r.gate_id)).toEqual([passes[1]]);
    expect(g.forPerson.map((r) => r.gate_id)).toEqual([passes[0]]);
    expect(recordSuggestedGates(db, { rfp_id, gate_ids: [passes[0]], actor_id: "joana.neal" }).ok).toBe(false);
    expect(recordSuggestedGates(db, { rfp_id, actor_id: "joana.neal" })).toMatchObject({ ok: true, message: "Marked 1 gate as met." });
    expect(gateRow(db, passes[0])).toMatchObject({ final_disposition: "unresolved", decided_by: "neil.brooks" });
  });

  it("an older press keeps its Undo on Start once a newer one is taken back, and two presses never share a batch", () => {
    const { db, rfp_id, passes } = setup(3, 0);
    const first = recordSuggestedGates(db, { rfp_id, gate_ids: [passes[0], passes[1]], actor_id: "joana.neal" });
    const second = recordSuggestedGates(db, { rfp_id, gate_ids: [passes[2]], actor_id: "joana.neal" });
    expect(second.batch).not.toBe(first.batch);
    expect(startGates(db, rfp_id).last).toMatchObject({ batch: second.batch, marked: 1 });
    unrecordSuggestedGates(db, JOANA, { rfp_id, batch: second.batch! });
    expect(startGates(db, rfp_id).last).toMatchObject({ batch: first.batch, marked: 2 });
  });

  it("a gate the other Undo already put back is left as it is, and nobody is named when nobody decided it", () => {
    const { db, rfp_id, passes } = setup(2, 0);
    const r = recordSuggestedGates(db, { rfp_id, actor_id: "joana.neal" });
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, r.batch!)).all() as WorkflowEventRow[];
    unrecordSuggestedGates(db, JOANA, { rfp_id, batch: r.batch! });
    const again = reverserOf(events[0])!(db, events[0], { principal: JOANA, undoes_turn: "turn-1" });
    expect(again).toMatchObject({ ok: false, alone: true, why: "Undo already put that gate back." });
    // Put back to open by hand with no decider: it stays, and no name is made up for it.
    const r2 = recordSuggestedGates(db, { rfp_id, actor_id: "joana.neal" });
    db.update(requirement_gates).set({ final_disposition: "unresolved", decided_by: null, decided_at: null }).where(eq(requirement_gates.gate_id, passes[0])).run();
    expect(unrecordSuggestedGates(db, JOANA, { rfp_id, batch: r2.batch! })).toEqual({ ok: true, message: "Took back 1 gate. 1 was changed since and stays as it is." });
  });
});
