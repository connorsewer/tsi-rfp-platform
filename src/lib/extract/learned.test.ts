import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { practice_rfps, requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { changeRequirementKinds } from "./edit";
import { assessGates, decideGate } from "./gates";
import { gateFollowsOwner, markGate, unmarkGate } from "./gate-mark";
import { lessonsFor, rowLessons } from "./learned";
import { sameKey } from "./requirements";
import { requirementsView } from "./requirements-view";
import { createExtractStubGateway } from "./stub-gateway";

const NIKKI = "nikki.parker";
const COVER = "The proponent must carry $5M in general liability cover for the term.";
const VISIT = "Bidders must attend the site visit at the main campus on the stated date.";

function rfp(db: Db, name: string) {
  return db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer" }).returning().get().rfp_id;
}

function row(db: Db, rfp_id: string, text: string, opts: { kind?: "question" | "instruction" | "boilerplate"; category?: string; ordinal?: number; ai?: boolean } = {}) {
  return db
    .insert(requirements)
    .values({ rfp_id, ordinal: opts.ordinal ?? 0, requirement_text: text, normalized_requirement: text, category: opts.category ?? "insurance", mandatory_level: "mandatory", kind: opts.kind ?? "question" })
    .returning()
    .get().requirement_id;
}

/** A gate the system suggested on a row. */
function suggested(db: Db, rfp_id: string, requirement_id: string) {
  return db
    .insert(requirement_gates)
    .values({ rfp_id, requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Cover on file.", confidence: 0.8, ai_run_id: "run-1" })
    .returning()
    .get().gate_id;
}

const day = () => "Oct 14";
const name = (id: string) => (id === NIKKI ? "Nikki Parker" : id);

describe("lessonsFor", () => {
  it("carries a person's kind for the same words from another RFP, and leaves this RFP's and a practice RFP's out", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU Custodial");
    const practice = rfp(db, "Practice");
    db.insert(practice_rfps).values({ rfp_id: practice, actor_id: NIKKI }).run();
    const next = rfp(db, "UCF Custodial");
    const a = row(db, fau, `4.2 ${VISIT}`);
    const p = row(db, practice, COVER, { kind: "instruction" });
    const own = row(db, next, COVER, { kind: "instruction" });
    changeRequirementKinds(db, { rfp_id: fau, requirement_ids: [a], kind: "instruction", actor_id: NIKKI });
    changeRequirementKinds(db, { rfp_id: practice, requirement_ids: [p], kind: "question", actor_id: NIKKI });
    changeRequirementKinds(db, { rfp_id: next, requirement_ids: [own], kind: "question", actor_id: NIKKI });

    const lessons = lessonsFor(db, next);
    // The outline label in front doesn't matter: the words do.
    expect(lessons.kinds.get(sameKey(VISIT))).toMatchObject({ kind: "instruction", by: NIKKI, rfp_name: "FAU Custodial" });
    expect(lessons.kinds.has(sameKey(COVER))).toBe(false);
  });

  it("takes the latest call where people settled the same words differently", () => {
    const db = openDb(":memory:");
    const one = rfp(db, "One");
    const two = rfp(db, "Two");
    const next = rfp(db, "Next");
    const a = row(db, one, VISIT);
    const b = row(db, two, VISIT);
    changeRequirementKinds(db, { rfp_id: one, requirement_ids: [a], kind: "instruction", actor_id: NIKKI });
    changeRequirementKinds(db, { rfp_id: two, requirement_ids: [b], kind: "boilerplate", actor_id: "joana" });
    expect(lessonsFor(db, next).kinds.get(sameKey(VISIT))).toMatchObject({ kind: "boilerplate", by: "joana", rfp_name: "Two" });
  });

  it("reads Make a gate, a disposition and Not a gate as calls on the words, and a routing's gate as none", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU Custodial");
    const next = rfp(db, "Next");
    const made = row(db, fau, VISIT, { kind: "instruction", category: "submission_condition" });
    markGate(db, { rfp_id: fau, requirement_id: made, actor_id: NIKKI });
    const cover = row(db, fau, COVER, { ordinal: 1 });
    decideGate(db, { gate_id: suggested(db, fau, cover), final_disposition: "not_a_gate", decided_by: NIKKI, notes: "Covered by the master agreement." });
    const passed = "The proponent must hold a current state contractor license for custodial work.";
    const lic = row(db, fau, passed, { ordinal: 2, category: "licensing" });
    decideGate(db, { gate_id: suggested(db, fau, lic), final_disposition: "pass", decided_by: NIKKI });

    const gates = lessonsFor(db, next).gates;
    expect(gates.get(sameKey(VISIT))).toMatchObject({ gate: true, how: "made" });
    expect(gates.get(sameKey(COVER))).toMatchObject({ gate: false, how: "not" });
    expect(gates.get(sameKey(passed))).toMatchObject({ gate: true, how: "recorded" });

    // Taking the made gate off is the newer call.
    const g = db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, made)).get()!;
    unmarkGate(db, { rfp_id: fau, gate_id: g.gate_id, actor_id: NIKKI });
    expect(lessonsFor(db, next).gates.get(sameKey(VISIT))).toMatchObject({ gate: false, how: "off" });
  });

  it("leaves out a kind Undo took back, even when the Undo's own event names no kind, and reads no other edit", () => {
    const db = openDb(":memory:");
    const earlier = rfp(db, "Earlier bid");
    const next = rfp(db, "Next");
    const r = row(db, earlier, VISIT);
    changeRequirementKinds(db, { rfp_id: earlier, requirement_ids: [r], kind: "instruction", actor_id: "former.writer" });
    const ev = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, r)).get()!;
    db.insert(workflow_events)
      .values({ rfp_id: earlier, event_type: "requirement.edited", actor_type: "user", actor_id: "former.writer", correlation_id: "words", related_object_type: "requirement", related_object_id: r, metadata: { changed: ["requirement_text"], after: { requirement_text: COVER, kind: "boilerplate" } } })
      .run();
    expect(lessonsFor(db, next).kinds.get(sameKey(VISIT))).toMatchObject({ kind: "instruction" });
    expect(lessonsFor(db, next).kinds.has(sameKey(COVER))).toBe(false);
    db.insert(workflow_events)
      .values({ rfp_id: earlier, event_type: "requirement.edited", actor_type: "user", actor_id: "former.writer", correlation_id: "undo", related_object_type: "requirement", related_object_id: r, metadata: { reverses: ev.event_id } })
      .run();
    expect(lessonsFor(db, next).kinds.has(sameKey(VISIT))).toBe(false);
  });

  it("leaves out a gate that came with routing the row to someone, and one Undo took back", () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU Custodial");
    const next = rfp(db, "Next");
    const r = row(db, fau, VISIT, { kind: "instruction" });
    const { gate_id } = markGate(db, { rfp_id: fau, requirement_id: r, actor_id: NIKKI });
    const ev = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, gate_id!)).get()!;
    // Undo writes an event that names the one it reverses.
    db.insert(workflow_events)
      .values({ rfp_id: fau, event_type: "requirement_gate.removed", actor_type: "user", actor_id: NIKKI, correlation_id: "undo", related_object_type: "requirement_gate", related_object_id: gate_id, metadata: { reverses: ev.event_id, requirement_id: r } })
      .run();
    expect(lessonsFor(db, next).gates.has(sameKey(VISIT))).toBe(false);

    // Routing an instruction to Joana makes a gate she confirms; that is who answers it, not a call that it is one.
    const routed = row(db, fau, COVER, { kind: "instruction", ordinal: 1 });
    gateFollowsOwner(db, { requirement_id: routed, rfp_id: fau, kind: "instruction" }, "joana", { actor_id: NIKKI, correlation_id: "route" });
    expect(db.select().from(requirement_gates).where(eq(requirement_gates.requirement_id, routed)).get()).toBeTruthy();
    expect(lessonsFor(db, next).gates.has(sameKey(COVER))).toBe(false);
  });
});

/** A gate model that suggests a pass on each row it is given. */
const ok = (ids: string[]) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-005": {
        status: "ok",
        failure: null,
        result: { gates: ids.map((id) => ({ requirement_id: id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "Cover on file.", confidence: 0.8, citations: [] })) },
      },
    },
  });

describe("assessGates with what people settled elsewhere", () => {
  it("doesn't suggest words a person recorded Not a gate, reads words a person made a gate, and says so on the row", async () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU Custodial");
    const cover = row(db, fau, COVER);
    decideGate(db, { gate_id: suggested(db, fau, cover), final_disposition: "not_a_gate", decided_by: NIKKI });
    // Not in a gate category, so the model would never read it, but Nikki made it a gate.
    const visit = row(db, fau, VISIT, { kind: "instruction", category: "submission_condition", ordinal: 1 });
    markGate(db, { rfp_id: fau, requirement_id: visit, actor_id: NIKKI });

    const next = rfp(db, "UCF Custodial");
    const c2 = row(db, next, COVER);
    const v2 = row(db, next, VISIT, { kind: "instruction", category: "submission_condition", ordinal: 1 });
    const result = await assessGates(db, ok([c2, v2]), next, "c1");
    expect(result.candidates).toBe(1);
    expect(db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, next)).all().map((g) => g.requirement_id)).toEqual([v2]);

    const rows = requirementsView(db, next).rows;
    expect(rows.find((r) => r.id === c2)!.taught[0]).toMatch(/^Not suggested as a gate because .* recorded the same words as not a gate on FAU Custodial, /);
    expect(rows.find((r) => r.id === v2)!.taught[0]).toMatch(/^Suggested as a gate because .* made the same words a gate on FAU Custodial, /);
  });
});

describe("a carried call never makes or takes off a gate on its own", () => {
  it("leaves a suggested gate already on the row, and writes the model's gate open, undecided", async () => {
    const db = openDb(":memory:");
    const fau = rfp(db, "FAU Custodial");
    const cover = row(db, fau, COVER);
    decideGate(db, { gate_id: suggested(db, fau, cover), final_disposition: "not_a_gate", decided_by: NIKKI });
    const visit = row(db, fau, VISIT, { kind: "instruction", category: "submission_condition", ordinal: 1 });
    markGate(db, { rfp_id: fau, requirement_id: visit, actor_id: NIKKI });

    const next = rfp(db, "UCF Custodial");
    const c2 = row(db, next, COVER);
    const already = suggested(db, next, c2);
    const v2 = row(db, next, VISIT, { kind: "instruction", category: "submission_condition", ordinal: 1 });
    // The model declines: nothing becomes a gate because Nikki made one elsewhere.
    const none = createExtractStubGateway({ outputs: { "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } } } });
    await assessGates(db, none, next, "c1");
    const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, next)).all();
    expect(gates.map((g) => g.gate_id)).toEqual([already]);
    expect(gates[0]).toMatchObject({ final_disposition: "unresolved", decided_by: null });

    // The model suggests one: it is a suggestion like any other, open until a person records it.
    db.delete(requirement_gates).where(eq(requirement_gates.gate_id, already)).run();
    await assessGates(db, ok([c2, v2]), next, "c2");
    const after = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, next)).all();
    expect(after.map((g) => g.requirement_id)).toEqual([v2]);
    expect(after[0]).toMatchObject({ final_disposition: "unresolved", decided_by: null, decided_at: null });
  });
});

describe("rowLessons", () => {
  const lessons = (over: Partial<ReturnType<typeof lessonsFor>> = {}) => ({ kinds: new Map(), gates: new Map(), ...over });
  const from = { rfp_id: "r", rfp_name: "FAU Custodial", by: NIKKI, at: "2026-10-14T15:00:00Z" };
  const taughtLines = (...a: Parameters<typeof rowLessons>) => rowLessons(...a).taught;

  it("says the kind only when the row has it and nothing is left to confirm", () => {
    const l = lessons({ kinds: new Map([[sameKey(VISIT), { ...from, kind: "instruction", heading_level: null }]]) });
    expect(taughtLines(l, { text: VISIT, kind: "instruction", reads_differ: null, gate: null }, name, day)).toEqual(["Marked an instruction because Nikki Parker marked the same words that way on FAU Custodial, Oct 14."]);
    expect(taughtLines(l, { text: VISIT, kind: "question", reads_differ: null, gate: null }, name, day)).toEqual([]);
    expect(taughtLines(l, { text: VISIT, kind: "instruction", reads_differ: "question", gate: null }, name, day)).toEqual([]);
  });

  it("names who gave the kind even while the two reads differ, and nothing for a row with another kind", () => {
    const l = lessons({ kinds: new Map([[sameKey(VISIT), { ...from, kind: "instruction", heading_level: null }]]) });
    expect(rowLessons(l, { text: VISIT, kind: "instruction", reads_differ: "question", gate: null }, name, day)).toEqual({ kind_from: `${name(from.by)} marked the same words that way on ${from.rfp_name}, ${day()}`, taught: [] });
    expect(rowLessons(l, { text: VISIT, kind: "question", reads_differ: null, gate: null }, name, day)).toEqual({ kind_from: null, taught: [] });
  });

  it("says Not suggested only while the row has no gate, and a made gate only on the system's gate", () => {
    const off = lessons({ gates: new Map([[sameKey(COVER), { ...from, gate: false, how: "off" as const }]]) });
    expect(taughtLines(off, { text: COVER, kind: "question", reads_differ: null, gate: null }, name, day)).toEqual(["Not suggested as a gate because Nikki Parker removed the same words as a gate on FAU Custodial, Oct 14."]);
    expect(taughtLines(off, { text: COVER, kind: "question", reads_differ: null, gate: { system: false } }, name, day)).toEqual([]);
    const made = lessons({ gates: new Map([[sameKey(COVER), { ...from, gate: true, how: "made" as const }]]) });
    expect(taughtLines(made, { text: COVER, kind: "question", reads_differ: null, gate: { system: false } }, name, day)).toEqual([]);
    expect(taughtLines(made, { text: COVER, kind: "question", reads_differ: null, gate: { system: true } }, name, day)).toEqual(["Suggested as a gate because Nikki Parker made the same words a gate on FAU Custodial, Oct 14."]);
  });
});
