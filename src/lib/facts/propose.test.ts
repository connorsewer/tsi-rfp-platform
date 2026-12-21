import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { registryFacts } from "@/lib/extract/gates";
import { unmarkGate } from "@/lib/extract/gate-mark";
import { decideFactRequest, FACT_HOME_ACTIONS, openFactRequests, requestPreview } from "./fact-home";
import { openProposalsByGate, proposable, proposalOf, proposeFact, withdrawProposal } from "./propose";
import { requirementsView } from "@/lib/extract/requirements-view";

const writer: Principal = { person_id: "nikki.parker", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const admin = { actor_id: "connor" as const };

function setup(gate: Partial<typeof S.requirement_gates.$inferInsert> = {}) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "State Medicaid Contact Center", issuer_name: "State", lifecycle_state: "decision_pending" }).returning().get();
  const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 3, category: "certification", requirement_text: "The contact center platform is FedRAMP Moderate authorized.", normalized_requirement: "x", source_label: "3.4" }).returning().get();
  const g = db
    .insert(S.requirement_gates)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, gate_category: "certification", system_classification: "unresolved", system_rationale: "No registry fact covers FedRAMP.", confidence: 0.6, ...gate })
    .returning()
    .get();
  return { db, rfp_id: rfp.rfp_id, gate_id: g.gate_id };
}

const input = (s: { rfp_id: string; gate_id: string }) => ({ rfp_id: s.rfp_id, gate_id: s.gate_id, statement: "The Genesis contact center platform is FedRAMP Moderate authorized.", holder: "platform" as const, said_by: "Casey Lyons, on a call Oct 9" });

describe("a fact proposed on a gate (D-194 3e)", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });

  it("is offered only on a held-evidence gate the system can't read as met and nobody has decided", () => {
    const base = { system_classification: "unresolved", final_disposition: "unresolved" } as const;
    expect(proposable(base, "certification")).toBe(true);
    expect(proposable({ ...base, system_classification: "likely_fail_candidate" }, "certification")).toBe(true);
    expect(proposable({ ...base, system_classification: "pass_candidate" }, "certification")).toBe(false);
    expect(proposable({ ...base, final_disposition: "fail" }, "certification")).toBe(false);
    expect(proposable(base, "geography")).toBe(false);
  });

  // D-578: held evidence is read from the row's category, so a person's Edit of the row counts, and the gate's own
  // category (Signet's free text) never does.
  it("reads the row's category, not the gate's: an Edit of the row's category changes it (D-578)", () => {
    const s = setup({ gate_category: "geography" });
    const view = () => requirementsView(s.db, s.rfp_id).rows.find((r) => r.gate?.gate_id === s.gate_id)!.gate!;
    expect(view().proposable).toBe(true);
    s.db.update(S.requirements).set({ category: "geography" }).run();
    expect(view().proposable).toBe(false);
  });

  it("never holds its gate: the row's category changes, and the gate is taken off, while the fact still waits and can be added (D-545)", async () => {
    const s = setup();
    expect(await runAction(FACT_HOME_ACTIONS.fact_propose, writer, input(s), { db: s.db })).toMatchObject({ ok: true });
    s.db.update(S.requirements).set({ category: "security" }).run();
    // A gate a person made comes off too; the proposal stays open on Facts.
    recordEvent(s.db, { rfp_id: s.rfp_id, correlation_id: "m", event_type: "requirement_gate.added", actor_type: "user", actor_id: "nikki.parker", related_object_type: "requirement_gate", related_object_id: s.gate_id, metadata: {} });
    s.db.update(S.requirement_gates).set({ ai_run_id: null }).run();
    expect(unmarkGate(s.db, { rfp_id: s.rfp_id, gate_id: s.gate_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const [r] = openFactRequests(s.db);
    expect(r).toBeDefined();
    expect(decideFactRequest(s.db, { request_id: r!.request_id, decision: "apply", ...admin })).toMatchObject({ ok: true });
  });

  it("waits on Facts as a new fact, with what holds it, and changes nothing until a super admin adds it", async () => {
    const s = setup();
    const before = registryFacts(s.db).length;
    expect(await runAction(FACT_HOME_ACTIONS.fact_propose, writer, input(s), { db: s.db })).toMatchObject({ ok: true });
    expect(registryFacts(s.db)).toHaveLength(before);
    const [r] = openFactRequests(s.db);
    expect(r).toMatchObject({ label: "New fact", asked: "The Genesis contact center platform is FedRAMP Moderate authorized.", proposed: { holder: "platform", holder_words: "A TSI platform or system", held_by: "Held by a TSI platform or system, not TSI as a company", said_by: "Casey Lyons, on a call Oct 9" } });
    expect(r!.reason).toBe("Proposed on State Medicaid Contact Center, gate 3.4. Holds it: A TSI platform or system. Who said so: Casey Lyons, on a call Oct 9.");
    // The same words again wait on the first, and so do other words on the same gate.
    expect(proposeFact(s.db, writer, input(s))).toMatchObject({ ok: false });
    expect(proposeFact(s.db, writer, { ...input(s), statement: "Genesis holds FedRAMP Moderate." })).toMatchObject({ ok: false, message: expect.stringContaining("already waiting") });
    // The gate shows the waiting proposal in the link's place.
    const gate = requirementsView(s.db, s.rfp_id).rows.find((x) => x.gate)!.gate!;
    expect(gate.proposed).toMatchObject({ statement: "The Genesis contact center platform is FedRAMP Moderate authorized." });
    expect(openProposalsByGate(s.db, s.rfp_id).has(s.gate_id)).toBe(true);

    // Anyone who edits adds it (D-536), and the gate assessor then reads it as the platform's, not TSI's.
    expect(requestPreview(s.db, { request_id: r!.request_id, decision: "apply" })).toMatchObject({ says: expect.stringContaining("Add “The Genesis contact center platform is FedRAMP Moderate authorized”") });
    expect(decideFactRequest(s.db, { request_id: r!.request_id, decision: "apply", ...admin })).toMatchObject({ ok: true });
    expect(openFactRequests(s.db)).toEqual([]);
    // Decided, the gate takes a proposal again.
    expect(openProposalsByGate(s.db, s.rfp_id).size).toBe(0);
    const added = registryFacts(s.db).map((f) => f.text).find((t) => t.includes("FedRAMP"));
    expect(added).toContain("Held by a TSI platform or system, not TSI as a company");
  });

  it("refuses a gate that is not open to it, and words that say nothing", async () => {
    const decided = setup({ final_disposition: "pass" });
    expect(await runAction(FACT_HOME_ACTIONS.fact_propose, writer, input(decided), { db: decided.db })).toMatchObject({ ok: false });
    const s = setup();
    expect(proposeFact(s.db, writer, { ...input(s), statement: "   " })).toMatchObject({ ok: false });
    expect(proposeFact(s.db, writer, { ...input(s), gate_id: "nope" })).toMatchObject({ ok: false });
    expect(openFactRequests(s.db)).toEqual([]);
  });

  it("closes as not added, and Undo takes back one nobody has answered", () => {
    const s = setup();
    const made = proposeFact(s.db, writer, input(s));
    if (!made.ok) throw new Error(made.message);
    const e = s.db.select().from(S.workflow_events).all().find((x) => x.event_type === "fact.new_proposed")!;
    expect(withdrawProposal(s.db, e, { principal: writer, undoes_turn: "t1" })).toEqual({ ok: true });
    expect(openFactRequests(s.db)).toEqual([]);

    const again = proposeFact(s.db, writer, input(s));
    if (!again.ok) throw new Error(again.message);
    expect(decideFactRequest(s.db, { request_id: again.request_id, decision: "dismiss", ...admin })).toMatchObject({ ok: true, message: "Closed the proposal. Nothing was added." });
    const e2 = s.db.select().from(S.workflow_events).all().filter((x) => x.event_type === "fact.new_proposed").at(-1)!;
    expect(withdrawProposal(s.db, e2, { principal: writer, undoes_turn: "t2" })).toMatchObject({ ok: false });
  });

  it("never guesses what holds a proposal whose record does not say: adding it refuses, closing it works", () => {
    const s = setup();
    const before = registryFacts(s.db).length;
    // One request whose proposal event is missing, and one whose event names no known holder.
    s.db.insert(S.fact_requests).values({ request_id: "q-none", fact_id: "new-none", value_text: "Genesis is FedRAMP Moderate authorized.", rfp_id: s.rfp_id, requested_by: "nikki.parker" }).run();
    s.db.insert(S.fact_requests).values({ request_id: "q-odd", fact_id: "new-odd", value_text: "Genesis is SOC 2 Type II audited.", rfp_id: s.rfp_id, requested_by: "nikki.parker" }).run();
    recordEvent(s.db, { correlation_id: "c-odd", rfp_id: s.rfp_id, event_type: "fact.new_proposed", actor_type: "user", actor_id: "nikki.parker", related_object_type: "fact", related_object_id: "new-odd", metadata: { request_id: "q-odd", holder: "someone" } });
    expect(proposalOf(s.db, "new-none")).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringContaining("does not say what holds it") });
    expect(proposalOf(s.db, "new-odd")).toMatchObject({ ok: false, code: "invalid_input" });
    expect(proposalOf(s.db, "fact-existing")).toBeNull();

    // Both stay on Facts so a super admin can close them, with the holder shown as not recorded.
    expect(openFactRequests(s.db).map((r) => [r.request_id, r.proposed])).toEqual([
      ["q-none", { holder: null, holder_words: "Not recorded", held_by: "What holds it was not recorded", said_by: null }],
      ["q-odd", { holder: null, holder_words: "Not recorded", held_by: "What holds it was not recorded", said_by: null }],
    ]);
    for (const request_id of ["q-none", "q-odd"]) {
      expect(requestPreview(s.db, { request_id, decision: "apply" })).toMatchObject({ ok: false, code: "invalid_input" });
      expect(decideFactRequest(s.db, { request_id, decision: "apply", ...admin })).toMatchObject({ ok: false, code: "invalid_input" });
    }
    expect(registryFacts(s.db)).toHaveLength(before);
    expect(requestPreview(s.db, { request_id: "q-none", decision: "dismiss" })).toMatchObject({ says: "Close Nikki Parker's proposal of “Genesis is FedRAMP Moderate authorized”, adding nothing", shows: { holds_it: null } });
    expect(decideFactRequest(s.db, { request_id: "q-none", decision: "dismiss", ...admin })).toMatchObject({ ok: true, message: "Closed the proposal. Nothing was added." });
    expect(openFactRequests(s.db).map((r) => r.request_id)).toEqual(["q-odd"]);
  });
});
