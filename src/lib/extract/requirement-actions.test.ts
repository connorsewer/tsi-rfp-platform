import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// WO-ask step 2, S2e-1: Requirements' acts, run through their definitions as a page's button and as Ask.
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
  it("say so when a press would change nothing, rather than writing an event that changes nothing (B3)", async () => {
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
