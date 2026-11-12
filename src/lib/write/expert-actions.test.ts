import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { questionExperts } from "./experts";
import { expertState } from "./expert-undo";

// D-509: a row's expert, chosen on Triage or by Ask, and Undo this turn putting each row back.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer" } as const;
const atPage: Principal = { ...JOANNA, via: "button", correlation_id: "b-1" };

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Oregon RFP", issuer_name: "Oregon", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, kind: "question" | "instruction" | "heading", category: string, text: string) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: `1.${ordinal + 1}`, category, kind, requirement_text: text, normalized_requirement: text }).returning().get();
  const question = row(0, "question", "security", "Describe role based access control.");
  const instruction = row(1, "instruction", "insurance", "Carry $5M liability cover.");
  const heading = row(2, "heading", "other", "Section 2");
  const neil = db.insert(S.people).values({ name: "Neil Carter", department: "IT" }).returning().get();
  const legal = db.insert(S.departments).values({ name: "Legal" }).returning().get();
  const old = db.insert(S.departments).values({ name: "Old team", archived_at: "2026-01-01T00:00:00.000Z" }).returning().get();
  db.insert(S.domain_owners).values({ person_id: neil.person_id, domain: "information_security", role_type: "primary" }).run();
  return { db, rfp_id: rfp.rfp_id, question, instruction, heading, neil, legal, old };
}
type Setup = ReturnType<typeof setup>;

const run = (s: Setup, principal: Principal, input: Record<string, unknown>) => runAction(REGISTRY.requirement_expert_set as unknown as ActionDef, principal, input, { db: s.db });
const rowOf = (s: Setup, id: string) => s.db.select().from(S.requirements).where(eq(S.requirements.requirement_id, id)).get()!;
const gateOn = (s: Setup, id: string) => s.db.select().from(S.requirement_gates).where(eq(S.requirement_gates.requirement_id, id)).get();

function turnOf(s: Setup): { turn_id: string; asAsk: Principal } {
  const base: Principal = { ...JOANNA, via: "ask", correlation_id: "ask.joanna.neal" };
  const opened = openConversation(s.db, base, { scope: "rfp", rfp_id: s.rfp_id, title: "Requirements" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(s.db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Legal takes 1.2." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(s.db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

describe("questionExperts", () => {
  it("shows Signet's suggestion until a person chooses, then the choice", async () => {
    const s = setup();
    const expertOf = (id: string) => questionExperts(s.db, s.rfp_id)(rowOf(s, id));
    expect(expertOf(s.question.requirement_id)).toMatchObject({ kind: "person", id: s.neil.person_id, suggested: true });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], department_id: s.legal.department_id })).toMatchObject({ ok: true });
    expect(expertOf(s.question.requirement_id)).toMatchObject({ kind: "department", name: "Legal", suggested: false });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], none: true })).toMatchObject({ ok: true });
    expect(expertOf(s.question.requirement_id)).toEqual({ kind: "none", suggested: false });
    // Read again keeps the row, and with it the choice; an untouched row is free to be read again.
    const touched = touchedRequirementIds(s.db, s.rfp_id);
    expect([touched.has(s.question.requirement_id), touched.has(s.heading.requirement_id)]).toEqual([true, false]);
  });

  it("reads an archived department as unset, so the suggestion shows again", () => {
    const s = setup();
    s.db.update(S.requirements).set({ expert_department_id: s.old.department_id, expert_set_by: "nikki.parker" }).where(eq(S.requirements.requirement_id, s.question.requirement_id)).run();
    expect(questionExperts(s.db, s.rfp_id)(rowOf(s, s.question.requirement_id))).toMatchObject({ kind: "person", suggested: true });
  });
});

describe("requirement_expert_set", () => {
  it("refuses a heading, an archived department and a choice that changes nothing", async () => {
    const s = setup();
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.heading.requirement_id], person_id: s.neil.person_id })).toMatchObject({ ok: false });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], department_id: s.old.department_id })).toMatchObject({ ok: false, message: "Choose a department on People." });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], person_id: s.neil.person_id, none: true })).toMatchObject({ ok: false });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], person_id: s.neil.person_id })).toMatchObject({ ok: true });
    expect(await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], person_id: s.neil.person_id })).toMatchObject({ ok: false });
  });

  it("stores the choice on each row with one event per row, and never touches the question's writer", async () => {
    const s = setup();
    const r = await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id, s.instruction.requirement_id], person_id: s.neil.person_id });
    expect(r).toMatchObject({ ok: true, message: "Neil Carter is now the expert for 2 requirements." });
    for (const id of [s.question.requirement_id, s.instruction.requirement_id]) {
      expect(rowOf(s, id)).toMatchObject({ expert_person_id: s.neil.person_id, expert_department_id: null, expert_set_by: JOANNA.actor_id, proposed_domain_owner_id: null });
    }
    const events = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "requirement.expert_set")).all();
    expect(events.map((e) => [e.related_object_id, e.previous_state, e.new_state]).sort()).toEqual(
      [
        [s.question.requirement_id, null, `person:${s.neil.person_id}`],
        [s.instruction.requirement_id, null, `person:${s.neil.person_id}`],
      ].sort(),
    );
  });

  it("makes an instruction a gate its expert confirms, and No expert takes that gate off (D-209)", async () => {
    const s = setup();
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.instruction.requirement_id], department_id: s.legal.department_id });
    expect(gateOn(s, s.instruction.requirement_id)).toBeDefined();
    expect(gateOn(s, s.question.requirement_id)).toBeUndefined();
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.instruction.requirement_id], none: true });
    expect(gateOn(s, s.instruction.requirement_id)).toBeUndefined();
  });

  it("leaves a gate someone decided as it is when the expert is cleared", async () => {
    const s = setup();
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.instruction.requirement_id], person_id: s.neil.person_id });
    const g = gateOn(s, s.instruction.requirement_id)!;
    s.db.update(S.requirement_gates).set({ final_disposition: "pass", decided_by: "nikki.parker" }).where(eq(S.requirement_gates.gate_id, g.gate_id)).run();
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.instruction.requirement_id], none: true });
    expect(gateOn(s, s.instruction.requirement_id)?.final_disposition).toBe("pass");
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.instruction.requirement_id], department_id: s.legal.department_id });
    expect(s.db.select().from(S.requirement_gates).all().filter((x) => x.requirement_id === s.instruction.requirement_id)).toHaveLength(1);
  });

  it("Undo this turn puts each row back, gate and all, and leaves a row someone changed since", async () => {
    const s = setup();
    const t = turnOf(s);
    expect(await run(s, t.asAsk, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id, s.instruction.requirement_id], department_id: s.legal.department_id })).toMatchObject({ ok: true });
    expect(gateOn(s, s.instruction.requirement_id)).toBeDefined();
    expect(undoTurn(s.db, atPage, t.turn_id)).toMatchObject({ ok: true });
    for (const id of [s.question.requirement_id, s.instruction.requirement_id]) expect(expertState(rowOf(s, id))).toBeNull();
    expect(gateOn(s, s.instruction.requirement_id)).toBeUndefined();

    const again = turnOf(s);
    await run(s, again.asAsk, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], department_id: s.legal.department_id });
    await run(s, atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], person_id: s.neil.person_id });
    expect(undoTurn(s.db, atPage, again.turn_id)).toMatchObject({ ok: false });
    expect(expertState(rowOf(s, s.question.requirement_id))).toBe(`person:${s.neil.person_id}`);
  });
});
