import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { answerRows } from "./answers";
import { assignQuestionOwners, ownerEvents, questionCover, questionDomains, questionsInScope, undoOwnerBatch, writerRefusal, writingTeam } from "./owners";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Owners RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const q = (label: string, category: string, text: string, kind: "question" | "instruction" = "question", ordinal = 0) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, category, kind, requirement_text: text, normalized_requirement: text }).returning().get();
  const reqs = [
    q("1.01", "experience", "How many years have you served public insurers?", "question", 0),
    q("1.02", "legal", "Describe any pending litigation.", "question", 1),
    q("4.01", "security", "Describe role based access control.", "question", 2),
    q("4.02", "privacy", "How do you protect personal information from a breach?", "question", 3),
    q("4.03", "geography", "Where are your offices?", "question", 4),
    q("9.01", "instructions", "Submit by portal.", "instruction", 5),
  ];
  const dani = db.insert(S.people).values({ name: "Danielle (Dani) Smathers", department: "Compliance" }).returning().get();
  const neil = db.insert(S.people).values({ name: "Neil Carter", department: "IT" }).returning().get();
  const lee = db.insert(S.people).values({ name: "Lee Counsel", department: "Legal" }).returning().get();
  // The assign tests give questions to these three, so each is on the writing team (D-302).
  db.insert(S.accounts).values([dani, neil, lee].map((p, i) => ({ person_id: p.person_id, actor_id: `writer.${i}`, role: "writer" as const }))).run();
  db.insert(S.domain_owners).values([
    { person_id: neil.person_id, domain: "information_security", role_type: "primary" },
    { person_id: dani.person_id, domain: "information_security", role_type: "contributor" },
    { person_id: lee.person_id, domain: "legal", role_type: "contributor" },
  ]).run();
  const [exp, legal, rbac, privacy, offices, instruction] = reqs;
  return { db, rfp, exp, legal, rbac, privacy, offices, instruction, dani, neil, lee };
}

const ownerOf = (db: ReturnType<typeof openDb>, id: string) =>
  db.select().from(S.requirements).where(eq(S.requirements.requirement_id, id)).get()!.proposed_domain_owner_id;

describe("assignQuestionOwners", () => {
  it("refuses a closed RFP, and so does Undo", () => {
    const { db, rfp, exp, dani } = seed();
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [exp.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(r.ok).toBe(true);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "won_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    const again = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "all" }, owner_id: NIKKI, actor_id: NIKKI });
    expect(again).toMatchObject({ ok: false, error: expect.stringContaining("closed (won)") });
    const undo = undoOwnerBatch(db, { rfp_id: rfp.rfp_id, correlation_id: r.ok ? r.correlation_id : "", actor_id: NIKKI });
    expect(undo).toMatchObject({ ok: false, error: expect.stringContaining("closed (won)") });
    expect(ownerOf(db, exp.requirement_id)).toBe(dani.person_id);
  });

  it("assigns one question and records actor, both owners and the reason", () => {
    const { db, rfp, rbac, neil } = seed();
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [rbac.requirement_id] }, owner_id: neil.person_id, actor_id: NIKKI, reason: "Owns access control" });
    expect(r).toMatchObject({ ok: true, changed: 1, unchanged: 0 });
    expect(ownerOf(db, rbac.requirement_id)).toBe(neil.person_id);
    const [ev] = ownerEvents(db, r.ok ? r.correlation_id : "");
    expect(ev).toMatchObject({
      event_type: "requirement.owner_assigned",
      actor_type: "user",
      actor_id: NIKKI,
      previous_state: null,
      new_state: neil.person_id,
      reason: "Owns access control",
      related_object_id: rbac.requirement_id,
      rfp_id: rfp.rfp_id,
    });
    expect(ev.metadata).toMatchObject({ previous_owner_id: null, owner_id: neil.person_id, rule: "manual", batch_size: 1 });
  });

  it("reassigns and clears, keeping the previous owner on each event", () => {
    const { db, rfp, rbac, neil, dani } = seed();
    const one = { kind: "questions" as const, requirement_ids: [rbac.requirement_id] };
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: neil.person_id, actor_id: NIKKI });
    const moved = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: dani.person_id, actor_id: NIKKI });
    expect(moved.ok && ownerEvents(db, moved.correlation_id)[0].metadata).toMatchObject({ previous_owner_id: neil.person_id, owner_id: dani.person_id });
    const cleared = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: null, actor_id: NIKKI });
    expect(cleared.ok).toBe(true);
    expect(ownerOf(db, rbac.requirement_id)).toBeNull();
    expect(cleared.ok && ownerEvents(db, cleared.correlation_id)[0]).toMatchObject({ previous_state: dani.person_id, new_state: null });
  });

  it("gives a whole section one owner under one correlation id, skipping those already theirs", () => {
    const { db, rfp, rbac, privacy, offices, dani } = seed();
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [privacy.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "section", section: "Section 4" }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 2, unchanged: 1 });
    const events = r.ok ? ownerEvents(db, r.correlation_id) : [];
    expect(events.map((e) => e.related_object_id).sort()).toEqual([rbac.requirement_id, offices.requirement_id].sort());
    expect(events.every((e) => e.metadata.batch_size === 2)).toBe(true);
  });

  it("assigns every unassigned question and leaves instructions and owned questions alone", () => {
    const { db, rfp, exp, instruction, neil, lee } = seed();
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [exp.requirement_id] }, owner_id: lee.person_id, actor_id: NIKKI });
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "unassigned" }, owner_id: neil.person_id, actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 4 });
    expect(ownerOf(db, exp.requirement_id)).toBe(lee.person_id);
    expect(ownerOf(db, instruction.requirement_id)).toBeNull();
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "unassigned" }, owner_id: neil.person_id, actor_id: NIKKI })).toEqual({ ok: false, error: "Every question already has an owner." });
  });

  it("gives every question to one person, and Undo puts back only what nobody changed since", () => {
    const { db, rfp, exp, legal, rbac, instruction, neil, lee, dani } = seed();
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [exp.requirement_id] }, owner_id: lee.person_id, actor_id: NIKKI });
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [rbac.requirement_id] }, owner_id: neil.person_id, actor_id: NIKKI });
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "all" }, owner_id: neil.person_id, actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 4, unchanged: 1 });
    expect(ownerOf(db, exp.requirement_id)).toBe(neil.person_id);
    expect(ownerOf(db, instruction.requirement_id)).toBeNull();
    // Someone moves one question on before the Undo.
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [legal.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    const u = undoOwnerBatch(db, { rfp_id: rfp.rfp_id, correlation_id: r.ok ? r.correlation_id : "", actor_id: NIKKI });
    expect(u).toMatchObject({ ok: true, changed: 3, unchanged: 1 });
    expect(ownerOf(db, exp.requirement_id)).toBe(lee.person_id);
    expect(ownerOf(db, rbac.requirement_id)).toBe(neil.person_id);
    expect(ownerOf(db, legal.requirement_id)).toBe(dani.person_id);
    expect(undoOwnerBatch(db, { rfp_id: rfp.rfp_id, correlation_id: "owners-none", actor_id: NIKKI })).toEqual({ ok: false, error: "There is nothing to undo." });
  });

  it("lets the actor take questions themself, and the Mine filter finds them", () => {
    const { db, rfp, legal } = seed();
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [legal.requirement_id] }, owner_id: NIKKI, actor_id: NIKKI }).ok).toBe(true);
    const rows = answerRows(db, rfp.rfp_id, [NIKKI]);
    expect(rows.filter((r) => r.mine).map((r) => r.label)).toEqual(["1.02"]);
    expect(rows.find((r) => r.label === "1.02")).toMatchObject({ owner_id: NIKKI, owner_name: "Nikki Parker" });
  });

  it("refuses without an actor, an unknown person, a question from elsewhere, or no change", () => {
    const { db, rfp, rbac, instruction, neil } = seed();
    const one = { kind: "questions" as const, requirement_ids: [rbac.requirement_id] };
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: neil.person_id, actor_id: " " }).ok).toBe(false);
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: "somebody.else", actor_id: NIKKI })).toEqual({ ok: false, error: "That person is not in the roster." });
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [instruction.requirement_id] }, owner_id: neil.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(assignQuestionOwners(db, { rfp_id: "other-rfp", scope: one, owner_id: neil.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: null, actor_id: NIKKI }).ok).toBe(false);
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: neil.person_id, actor_id: NIKKI });
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: one, owner_id: neil.person_id, actor_id: NIKKI }).ok).toBe(false);
    expect(db.select().from(S.workflow_events).all()).toHaveLength(1);
  });

  it("gives a question only to the writing team; an expert, a viewer or a turned-off writer is asked instead (D-302)", () => {
    const { db, rfp, rbac, instruction, neil } = seed();
    const kelsey = db.insert(S.people).values({ name: "Kelsey Ruiz", department: "HR" }).returning().get();
    const viewer = db.insert(S.people).values({ name: "Val Viewer" }).returning().get();
    db.insert(S.accounts).values({ person_id: viewer.person_id, actor_id: "val.viewer", role: "viewer" }).run();
    db.update(S.accounts).set({ turned_off_at: "2026-10-01T00:00:00.000Z" }).where(eq(S.accounts.person_id, neil.person_id)).run();
    for (const who of [kelsey, viewer, neil]) {
      const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "questions", requirement_ids: [rbac.requirement_id] }, owner_id: who.person_id, actor_id: NIKKI });
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Only the writing team writes questions") });
    }
    expect(ownerOf(db, rbac.requirement_id)).toBeNull();
    // An instruction's person confirms TSI can comply, so an expert can be that.
    const ok = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id] }, owner_id: kelsey.person_id, actor_id: NIKKI });
    expect(ok).toMatchObject({ ok: true, changed: 1 });
    // A pick that mixes in a question is refused whole.
    const mixed = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id, rbac.requirement_id] }, owner_id: kelsey.person_id, actor_id: NIKKI });
    expect(mixed).toMatchObject({ ok: false });
    expect(writingTeam(db).map((p) => p.name)).toEqual(["Danielle (Dani) Smathers", "Lee Counsel"]);
    // A writer named by actor id is on the team; an expert's is not.
    expect(writerRefusal(db, "writer.0", NIKKI, [{ kind: "question" }])).toBeNull();
    expect(writerRefusal(db, "val.viewer", NIKKI, [{ kind: "question" }])).toContain("Only the writing team");
  });

  it("scopes a section the way the Answers list groups it", () => {
    const { db, rfp } = seed();
    expect(questionsInScope(db, rfp.rfp_id, { kind: "section", section: "Section 1" }).map((q) => q.source_label)).toEqual(["1.01", "1.02"]);
  });
});

describe("a question's suggested expert (D-302)", () => {
  it("maps a category to its domain first and falls back to the question's words", () => {
    expect(questionDomains({ category: "security", requirement_text: "x" })).toEqual(["information_security"]);
    expect(questionDomains({ category: "customer_service", requirement_text: "x" })).toEqual(["service_and_solution"]);
    // Finance is its own category, apart from pricing, so it reaches the finance owner and not the pricing one.
    expect(questionDomains({ category: "finance", requirement_text: "x" })).toEqual(["finance"]);
    expect(questionDomains({ category: "pricing", requirement_text: "x" })).toEqual(["pricing"]);
    expect(questionDomains({ category: "privacy", requirement_text: "Report any breach." })).toContain("information_security");
    expect(questionDomains({ category: "geography", requirement_text: "Where are you?" })).toEqual([]);
  });

  it("suggests the domain's owner, and nobody for a contributor alone or where no one is on file", () => {
    const { db, rfp, neil } = seed();
    expect(questionCover(db, { rfp_id: rfp.rfp_id, category: "security", requirement_text: "" })?.ask?.person_id).toBe(neil.person_id);
    expect(questionCover(db, { rfp_id: rfp.rfp_id, category: "legal", requirement_text: "" })).toBeNull();
    expect(questionCover(db, { rfp_id: rfp.rfp_id, category: "experience", requirement_text: "How many years?" })).toBeNull();
  });
});

describe("rows picked on Requirements", () => {
  const heading = (db: ReturnType<typeof openDb>, rfp_id: string) =>
    db.insert(S.requirements).values({ rfp_id, ordinal: 6, source_label: "9", category: "other", kind: "heading", heading_level: 1, requirement_text: "Submission", normalized_requirement: "Submission" }).returning().get();

  it("gives a question and an instruction one owner in one batch, and Undo takes both back", () => {
    const { db, rfp, rbac, instruction, dani } = seed();
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [rbac.requirement_id, instruction.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 2, unchanged: 0 });
    expect([ownerOf(db, rbac.requirement_id), ownerOf(db, instruction.requirement_id)]).toEqual([dani.person_id, dani.person_id]);
    expect(ownerEvents(db, r.ok ? r.correlation_id : "")).toHaveLength(2);
    expect(undoOwnerBatch(db, { rfp_id: rfp.rfp_id, correlation_id: r.ok ? r.correlation_id : "", actor_id: NIKKI })).toMatchObject({ ok: true, changed: 2 });
    expect([ownerOf(db, rbac.requirement_id), ownerOf(db, instruction.requirement_id)]).toEqual([null, null]);
  });

  it("refuses a heading, and a removed row, and changes nothing", () => {
    const { db, rfp, instruction, dani } = seed();
    const h = heading(db, rfp.rfp_id);
    const withHeading = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id, h.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(withHeading).toEqual({ ok: false, error: "Only questions and instructions on this RFP take an owner." });
    db.update(S.requirements).set({ status: "not_applicable" }).where(eq(S.requirements.requirement_id, instruction.requirement_id)).run();
    const removed = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(removed.ok).toBe(false);
    expect(ownerOf(db, instruction.requirement_id)).toBeNull();
  });

  it("says a requirement already has that owner, in the requirement's word", () => {
    const { db, rfp, instruction, dani } = seed();
    const scope = { kind: "rows" as const, requirement_ids: [instruction.requirement_id] };
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: dani.person_id, actor_id: NIKKI });
    expect(assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: dani.person_id, actor_id: NIKKI })).toEqual({ ok: false, error: "That requirement already has that owner." });
  });

  it("leaves the question-only scopes on questions", () => {
    const { db, rfp, instruction } = seed();
    expect(questionsInScope(db, rfp.rfp_id, { kind: "all" }).map((q) => q.requirement_id)).not.toContain(instruction.requirement_id);
    expect(questionsInScope(db, rfp.rfp_id, { kind: "rows", requirement_ids: [instruction.requirement_id] }).map((q) => q.requirement_id)).toEqual([instruction.requirement_id]);
  });
});

// D-209 on D-205: an instruction routed to someone becomes a gate they confirm.
describe("a routed instruction becomes a gate", () => {
  const gateOn = (db: ReturnType<typeof openDb>, id: string) => db.select().from(S.requirement_gates).where(eq(S.requirement_gates.requirement_id, id)).get();

  it("makes an open gate with no suggestion when the owner is set, and takes it off when the owner is cleared", () => {
    const { db, rfp, rbac, instruction, dani } = seed();
    const scope = { kind: "rows" as const, requirement_ids: [rbac.requirement_id, instruction.requirement_id] };
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: dani.person_id, actor_id: NIKKI });
    // The question is not made a gate; the instruction is.
    expect(gateOn(db, rbac.requirement_id)).toBeUndefined();
    expect(gateOn(db, instruction.requirement_id)).toMatchObject({ final_disposition: "unresolved", system_classification: "unresolved", ai_run_id: null, gate_category: instruction.category });
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id] }, owner_id: null, actor_id: NIKKI });
    expect(gateOn(db, instruction.requirement_id)).toBeUndefined();
  });

  it("leaves a gate someone decided, and a gate already on the row, as they are", () => {
    const { db, rfp, instruction, dani } = seed();
    const scope = { kind: "rows" as const, requirement_ids: [instruction.requirement_id] };
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: dani.person_id, actor_id: NIKKI });
    const g = gateOn(db, instruction.requirement_id)!;
    db.update(S.requirement_gates).set({ final_disposition: "pass", decided_by: NIKKI }).where(eq(S.requirement_gates.gate_id, g.gate_id)).run();
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: null, actor_id: NIKKI });
    expect(gateOn(db, instruction.requirement_id)?.final_disposition).toBe("pass");
    assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope, owner_id: dani.person_id, actor_id: NIKKI });
    expect(db.select().from(S.requirement_gates).all().filter((x) => x.requirement_id === instruction.requirement_id)).toHaveLength(1);
  });

  it("Undo of the batch takes the gate it made off with the owner", () => {
    const { db, rfp, instruction, dani } = seed();
    const r = assignQuestionOwners(db, { rfp_id: rfp.rfp_id, scope: { kind: "rows", requirement_ids: [instruction.requirement_id] }, owner_id: dani.person_id, actor_id: NIKKI });
    expect(gateOn(db, instruction.requirement_id)).toBeDefined();
    undoOwnerBatch(db, { rfp_id: rfp.rfp_id, correlation_id: r.ok ? r.correlation_id : "", actor_id: NIKKI });
    expect(gateOn(db, instruction.requirement_id)).toBeUndefined();
  });
});
