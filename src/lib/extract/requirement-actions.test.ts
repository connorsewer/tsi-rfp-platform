import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { REMOVED_STATUS } from "./edit";

// Requirements' acts, run through their definitions as a page's button and as Ask.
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
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", submission_deadline: "2026-10-30T22:00:00.000Z" }).returning().get();
  const other = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", lifecycle_state: "drafting" }).returning().get();
  const question = db
    .insert(S.requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Carry $5M liability cover.", normalized_requirement: "Carry $5M liability cover.", category: "insurance", kind: "question", mandatory_level: "mandatory", source_label: "2.1" })
    .returning()
    .get();
  const otherQuestion = db.insert(S.requirements).values({ rfp_id: other.rfp_id, ordinal: 0, requirement_text: "Name your auditor.", normalized_requirement: "x", category: "other", kind: "question" }).returning().get();
  const otherGate = db
    .insert(S.requirement_gates)
    .values({ rfp_id: other.rfp_id, requirement_id: otherQuestion.requirement_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "x", confidence: 0.9 })
    .returning()
    .get();
  const form = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "W-9" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, question, otherGate, form };
}

type Setup = ReturnType<typeof setup>;

/** A finished turn of Joanna's, and Joanna as Ask acting on it. */
function turnOf(s: Setup): { turn_id: string; asAsk: Principal } {
  const base: Principal = { ...JOANNA, via: "ask", correlation_id: "ask.joanna.neal" };
  const opened = openConversation(s.db, base, { scope: "rfp", rfp_id: s.rfp_id, title: "Requirements" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(s.db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Read it again." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(s.db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

const run = (s: Setup, name: keyof typeof REGISTRY, principal: Principal, input: Record<string, unknown>) => runAction(REGISTRY[name] as unknown as ActionDef, principal, input, { db: s.db });

describe("Requirements' acts", () => {
  it("say so when a press would change nothing, rather than writing an event that changes nothing", async () => {
    const s = setup();
    const same = { rfp_id: s.rfp_id, requirement_id: s.question.requirement_id, text: s.question.requirement_text, label: "2.1", mandatory_level: "mandatory", kind: "question", heading_level: null };
    expect(await run(s, "requirement_edit", atPage, same)).toEqual({ ok: false, message: "Nothing changed: it already reads that way." });
    expect(await run(s, "requirement_set_kinds", atPage, { rfp_id: s.rfp_id, requirement_ids: [s.question.requirement_id], kind: "question", heading_level: null })).toEqual({
      ok: false,
      message: "Nothing changed: it is already marked Question to answer.",
    });
    expect(await run(s, "artifact_clear", atPage, { rfp_id: s.rfp_id, required_artifact_id: s.form.required_artifact_id })).toEqual({ ok: false, message: "Nothing changed: W-9 isn't marked provided." });
    expect(s.db.select().from(S.workflow_events).all()).toEqual([]);
  });

  it("record a gate only on its own RFP", async () => {
    const s = setup();
    const result = await run(s, "gate_record", atPage, { rfp_id: s.rfp_id, gate_id: s.otherGate.gate_id, final_disposition: "pass", notes: "Cover is on file." });
    expect(result).toMatchObject({ ok: false });
    expect(s.db.select().from(S.requirement_gates).get()!.final_disposition).toBe(s.otherGate.final_disposition);
    expect(s.db.select().from(S.workflow_events).all()).toEqual([]);
  });

  it("refuse to start a read again once the person's week is used up, before anything is queued (fork 5)", async () => {
    const s = setup();
    // A writer's allowance is a week's $20; with no account a person reads as the demo super admin (a day's $50).
    const joanna = s.db.insert(S.people).values({ name: "Joanna Neal" }).returning().get();
    s.db.insert(S.accounts).values({ person_id: joanna.person_id, actor_id: JOANNA.actor_id, role: "writer" }).run();
    s.db
      .insert(S.ai_runs)
      .values({ correlation_id: "spent", task_id: "AI-TASK-035", task_version: "1", kind: "generate", provider: "openai", model_id: "gpt-6-sol", prompt_hash: "h", schema_version: "1", status: "ok", cost_usd: 25, spend_owner: JOANNA.actor_id, via: "ask" })
      .run();
    expect(await run(s, "rfp_read_again", atPage, { rfp_id: s.rfp_id })).toMatchObject({
      ok: false,
      code: "over_allowance",
      message: "Nothing was started: your AI allowance for this week is used up. It starts again on Monday.",
    });
    expect(s.db.select().from(S.jobs).all()).toEqual([]);
  });
});

describe("Undo this turn and a run the turn started", () => {
  it("refuses while a read the turn started is still going, and never waits on another turn's", () => {
    const s = setup();
    const t = turnOf(s);
    const now = new Date().toISOString();
    const job = s.db
      .insert(S.jobs)
      .values({ kind: "reread", rfp_id: s.rfp_id, correlation_id: "reread-1", status: "running", payload: { actor_id: JOANNA.actor_id, spend_owner: JOANNA.actor_id, via: "ask", turn_id: t.turn_id }, started_at: now, heartbeat_at: now })
      .returning()
      .get();
    const atButton: Principal = { ...JOANNA, via: "button", correlation_id: "undo-1" };
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: false, code: "invalid_input", message: "Nothing was undone: a run this turn started is still going. Undo it once that finishes." });
    s.db.update(S.jobs).set({ payload: { ...job.payload, turn_id: "another-turn" } }).run();
    expect(undoTurn(s.db, atButton, t.turn_id)).toMatchObject({ ok: false, message: "Nothing was undone: nothing from this turn is left to undo. What it changed is already back as it was." });
  });
});

describe("a gate's disposition on Ask's always-human card (WO-ask step 3, 2b)", () => {
  const asAsk: Principal = { ...JOANNA, via: "ask", correlation_id: "ask.joanna.t1" };
  /** Joanna at her own card: the press route gives each press its own correlation id. */
  const maker: Principal = { ...JOANNA, via: "button", correlation_id: "press-1" };
  const gateRecord = REGISTRY.gate_record as unknown as ActionDef;

  /** 2.1's insurance gate on the RFP, which the system suggests passes. */
  function gated(classification: "pass_candidate" | "conditional_candidate" = "pass_candidate") {
    const s = setup();
    const gate = s.db
      .insert(S.requirement_gates)
      .values({ rfp_id: s.rfp_id, requirement_id: s.question.requirement_id, gate_category: "insurance", system_classification: classification, system_rationale: "The RFP asks for $5M.", confidence: 0.8 })
      .returning()
      .get();
    const gateOf = () => s.db.select().from(S.requirement_gates).where(eq(S.requirement_gates.gate_id, gate.gate_id)).get()!;
    return { ...s, gate_id: gate.gate_id, gateOf };
  }
  const minted = async (s: Setup, input: Record<string, unknown>) => {
    const r = await mintCard(s.db, gateRecord, asAsk, input);
    if (!r.ok) throw new Error(r.message);
    return r.card_id;
  };

  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });

  it("is drawn from the gate alone, as the page's gate form with the props the page gives it, the system's read only suggested", async () => {
    const s = gated();
    const drawn = await gateRecord.preview!({ rfp_id: s.rfp_id, gate_id: s.gate_id }, { db: s.db, principal: asAsk });
    expect(drawn).toMatchObject({
      says: "Record a disposition on 2.1's insurance gate under your name",
      offers: { final_disposition: { suggested: "pass" } },
      from: "buyer_file",
    });
    expect("form" in drawn && drawn.form).toEqual({ rfpId: s.rfp_id, gateId: s.gate_id, current: "unresolved", suggested: "pass_candidate" });
    expect(Object.keys("versions" in drawn ? drawn.versions : {}).sort()).toEqual([`requirement_gates:${s.gate_id}`, `requirements:${s.question.requirement_id}`]);
    // A conditional gate passes by an exception or an equivalent control: only the person knows which.
    const conditional = gated("conditional_candidate");
    expect(await gateRecord.preview!({ rfp_id: conditional.rfp_id, gate_id: conditional.gate_id }, { db: conditional.db, principal: asAsk })).toMatchObject({ offers: { final_disposition: { suggested: null } } });
  });

  it("offers a decided gate again, beside the disposition recorded now, as the page does", async () => {
    const s = gated();
    await run(s, "gate_record", atPage, { rfp_id: s.rfp_id, gate_id: s.gate_id, final_disposition: "pass", notes: "Cover is on file." });
    expect(await gateRecord.preview!({ rfp_id: s.rfp_id, gate_id: s.gate_id }, { db: s.db, principal: asAsk })).toMatchObject({
      says: "Record a disposition on 2.1's insurance gate, beside the pass recorded now, under your name",
      form: { current: "pass" },
    });
  });

  it("refuses a gate that is gone, on another RFP, or on a requirement taken off the list", async () => {
    const s = gated();
    const NO_GATE = "That gate isn't on this RFP's list. Read Requirements again, on ?filter=gates, for its id.";
    const ctx = { db: s.db, principal: asAsk };
    expect(await gateRecord.preview!({ rfp_id: s.rfp_id, gate_id: "gone" }, ctx)).toMatchObject({ ok: false, code: "invalid_input", message: NO_GATE });
    expect(await gateRecord.preview!({ rfp_id: s.rfp_id, gate_id: s.otherGate.gate_id }, ctx)).toMatchObject({ ok: false, message: NO_GATE });
    s.db.update(S.requirements).set({ status: REMOVED_STATUS }).where(eq(S.requirements.requirement_id, s.question.requirement_id)).run();
    expect(await gateRecord.preview!({ rfp_id: s.rfp_id, gate_id: s.gate_id }, ctx)).toMatchObject({ ok: false, message: NO_GATE });
  });

  it("is made with the person's fields empty, and refuses a disposition or a rationale Ask names", async () => {
    const s = gated();
    for (const held of [{ final_disposition: "pass" }, { notes: "Cover is on file." }]) {
      const refused = await mintCard(s.db, gateRecord, asAsk, { rfp_id: s.rfp_id, gate_id: s.gate_id, ...held });
      expect(refused).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/is the person's to fill on the card/) });
    }
    const id = await minted(s, { rfp_id: s.rfp_id, gate_id: s.gate_id });
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()?.action_input).toEqual({ rfp_id: s.rfp_id, gate_id: s.gate_id });
    const view = (await cardViews(s.db, asAsk, [asAsk.correlation_id]))[id];
    expect(view.form).toEqual({ kind: "gate", props: { rfpId: s.rfp_id, gateId: s.gate_id, current: "unresolved", suggested: "pass_candidate" }, rfp_id: s.rfp_id, actor_id: asAsk.actor_id });
    expect(view.person?.map((f) => [f.name, f.kind, f.required, f.suggested])).toEqual([
      ["final_disposition", "choice", true, "pass"],
      ["notes", "words", true, null],
    ]);
    expect(view.person?.[0].options.map((o) => o.label)).toEqual(["Pass", "Exception approved", "Equivalent control", "Unresolved", "Fail", "Not a gate"]);
  });

  it("records the person's disposition and rationale as theirs via Ask, and refuses a press missing either or a disposition the form doesn't offer", async () => {
    const s = gated();
    const id = await minted(s, { rfp_id: s.rfp_id, gate_id: s.gate_id });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { notes: "Cover is on file." } })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Disposition". Pick one and press again.' });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { final_disposition: "pass" } })).toMatchObject({ ok: false, message: 'Nothing was recorded: the card\'s field "Rationale" is empty. Fill it in and press again.' });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { final_disposition: "maybe", notes: "x" } })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/the card doesn't offer that change/) });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { gate_id: s.otherGate.gate_id, final_disposition: "pass", notes: "x" } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card doesn't offer that change/) });
    expect(s.gateOf().final_disposition).toBe("unresolved");
    expect(s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "requirement_gate.disposition_recorded")).all()).toEqual([]);

    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { final_disposition: "fail", notes: "Our cover tops out at $2M." } })).toMatchObject({ ok: true, message: "Disposition recorded." });
    expect(s.gateOf()).toMatchObject({ final_disposition: "fail", decided_by: "joanna.neal", decision_notes: "Our cover tops out at $2M." });
    const recorded = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "requirement_gate.disposition_recorded")).get()!;
    expect(recorded).toMatchObject({ actor_id: "joanna.neal", new_state: "fail", reason: "Our cover tops out at $2M.", metadata: { via: "ask", turn_id: asAsk.correlation_id, rationale_from: "typed" } });
  });

  it("goes stale once someone records a disposition on the gate", async () => {
    const s = gated();
    const id = await minted(s, { rfp_id: s.rfp_id, gate_id: s.gate_id });
    await run(s, "gate_record", atPage, { rfp_id: s.rfp_id, gate_id: s.gate_id, final_disposition: "pass", notes: "Cover is on file." });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { final_disposition: "fail", notes: "x" } })).toMatchObject({ ok: false, code: "moved_on" });
    expect(s.gateOf().final_disposition).toBe("pass");
  });
});
