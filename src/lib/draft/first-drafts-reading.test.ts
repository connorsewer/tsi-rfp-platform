import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

/** D-519: drafting waits for the pursue decision again, for this test only. */
const offBeforePursue = () => {
  vi.stubEnv("DRAFT_BEFORE_PURSUE", "off");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};

/**
 * D-506b, D-595: first drafts start on their own once drafting is allowed. Every empty question but an expert's
 * subject gets a draft, nothing asks an expert, and a person can take the run back. The drafter and the
 * best guess are stubbed; the run, its plan and the take back are real.
 */

vi.mock("./draft", async (original) => {
  const real = await original<typeof import("./draft")>();
  return {
    ...real,
    draftResponse: vi.fn(async (db: Db, _gateway: unknown, input: { rfp_id: string; requirement_id: string }) => {
      DRAFTED.push(input.requirement_id);
      if (DECLINE.has(input.requirement_id)) return { status: "cannot_complete_safely", response_item: null, retrieval_snapshot_id: null, ai_run_id: null, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0.02, input_tokens: 1, output_tokens: 1 };
      const run = db
        .insert(S.ai_runs)
        .values({ correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "stub", prompt_hash: input.requirement_id, schema_version: "1", status: "ok", cost_usd: 0.02, output: { result: { result: { open_questions: [] } } } })
        .returning()
        .get();
      const response_item = db.insert(S.response_items).values({ rfp_id: input.rfp_id, requirement_id: input.requirement_id, response_text: "A draft.", status: "drafted", ai_run_id: run.ai_run_id }).returning().get();
      return { status: "ok", response_item, retrieval_snapshot_id: null, ai_run_id: run.ai_run_id, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0.02, input_tokens: 1, output_tokens: 1 };
    }),
  };
});
vi.mock("./check-answer", () => ({ checkAnswer: vi.fn(async () => ({ citations: { cost_usd: 0 }, governance: { cost_usd: 0 } })), isChecking: () => false }));
vi.mock("./best-guess", async (original) => {
  const real = await original<typeof import("./best-guess")>();
  return {
    ...real,
    writeBestGuess: vi.fn(async (db: Db, _gateway: unknown, input: { rfp_id: string; requirement_id: string; actor_id: string; correlation_id: string }) => {
      GUESSED.push(input.requirement_id);
      const change = db
        .insert(S.proposed_changes)
        .values({ rfp_id: input.rfp_id, source: "best_guess", batch_id: input.correlation_id, target_type: "response_item", target_id: input.requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: input.actor_id })
        .returning()
        .get();
      return { ok: true, change_id: change.proposed_change_id, blanks: 1, parts: 1 };
    }),
  };
});

// Take back itself is covered in take-back.test.ts; here only that first drafts read it.
const TAKEN = new Set<string>();
vi.mock("./take-back", async (original) => {
  const real = await original<typeof import("./take-back")>();
  return { ...real, firstDraftsTakenBack: vi.fn((db: Db, rfp_id: string) => TAKEN.has(rfp_id) || real.firstDraftsTakenBack(db, rfp_id)) };
});

const DRAFTED: string[] = [];
const GUESSED: string[] = [];
const DECLINE = new Set<string>();

const { startFirstDrafts } = await import("./autopilot");
// Loaded here, outside any test's time limit: first drafts load it on their first start.
await import("./take-back");
const { draftingRefusal, PRE_DECISION_DRAFTING_TASK } = await import("./draft");

const idle = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

function seed(levels: Array<"approved" | "partial" | "none">, categories: string[] = []) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const qs = levels.map((_, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: categories[i] ?? "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get(),
  );
  const read = () =>
    db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows: qs.map((q, i) => ({ r: q.requirement_id, l: levels[i], c: null, s: null })) } }).run();
  return { db, rfp, qs, read };
}

async function finished(db: Db) {
  for (let i = 0; i < 200; i++) {
    const job = db.select().from(S.jobs).all().filter((j) => j.kind === "drafting").at(-1);
    if (job && job.status !== "running" && job.status !== "queued") return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("The run never finished.");
}

describe("first drafts while reading (D-506b)", () => {
  afterEach(() => {
    DRAFTED.length = 0;
    GUESSED.length = 0;
    DECLINE.clear();
    TAKEN.clear();
    delete process.env.AUTOPILOT;
  });

  it("D-595: drafts the gaps too, writes no best guess, and leaves an expert's subject waiting", async () => {
    const { db, rfp, qs, read } = seed(["approved", "none", "none"], ["security", "security", "pricing"]);
    read();
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).toMatchObject({ started: true, fits: 2 });
    const job = await finished(db);
    expect(job.status).toBe("succeeded");
    expect(DRAFTED.sort()).toEqual([qs[0], qs[1]].map((q) => q.requirement_id).sort());
    expect(GUESSED).toEqual([]);
    expect(db.select().from(S.proposed_changes).all()).toHaveLength(0);
    expect(db.select().from(S.response_items).all().map((r) => r.requirement_id)).not.toContain(qs[2].requirement_id);
  });

  it("waits for the library read, then drafts every question but an expert's subject, asking no expert", async () => {
    const { db, rfp, qs, read } = seed(["approved", "partial", "none", "none"], ["security", "security", "security", "pricing"]);
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "pursue")).toEqual({ started: false, reason: "The library read has not finished yet." });
    read();
    const start = await startFirstDrafts(db, idle, rfp.rfp_id, "reading");
    expect(start).toMatchObject({ started: true, fits: 3 });
    // A second start while the run is live does nothing.
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "pursue")).toMatchObject({ started: false });
    const job = await finished(db);
    expect(job.status).toBe("succeeded");
    expect(DRAFTED.sort()).toEqual([qs[0], qs[1], qs[2]].map((q) => q.requirement_id).sort());
    // Pricing stays with an expert, and is counted as a gap.
    expect(GUESSED).toEqual([]);
    expect(job.payload).toMatchObject({ gaps: 1 });
    expect(db.select().from(S.sme_questions).all()).toHaveLength(0);
  });

  it("D-595: a declined draft is not followed by a best guess", async () => {
    const { db, rfp, qs, read } = seed(["partial"]);
    read();
    DECLINE.add(qs[0].requirement_id);
    await startFirstDrafts(db, idle, rfp.rfp_id, "reading");
    await finished(db);
    expect(DRAFTED).toEqual([qs[0].requirement_id]);
    expect(GUESSED).toEqual([]);
  });

  it("starts again for the questions still empty, and leaves alone those with an answer or a waiting guess", async () => {
    const { db, rfp, qs, read } = seed(["approved", "none", "approved"]);
    read();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: qs[0].requirement_id, response_text: "Mine.", status: "drafted" }).run();
    // A best guess from before D-595 still holds its question.
    db.insert(S.proposed_changes).values({ rfp_id: rfp.rfp_id, source: "best_guess", batch_id: "older", target_type: "response_item", target_id: qs[1].requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "signet.first_drafts" }).run();
    await startFirstDrafts(db, idle, rfp.rfp_id, "reading");
    await finished(db);
    expect(DRAFTED).toEqual([qs[2].requirement_id]);
    expect(GUESSED).toEqual([]);
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).toMatchObject({ started: false });
  });

  it("does not start again on its own after a person takes the run back", async () => {
    const { db, rfp, read } = seed(["none", "none"]);
    read();
    await startFirstDrafts(db, idle, rfp.rfp_id, "reading");
    await finished(db);
    expect(db.select().from(S.response_items).all()).toHaveLength(2);
    TAKEN.add(rfp.rfp_id);
    db.delete(S.response_items).run();
    const again = await startFirstDrafts(db, idle, rfp.rfp_id, "reading");
    expect(again.started).toBe(false);
  });

  it("starts only at plan confirm in plan mode, and never when off", async () => {
    const { db, rfp, read } = seed(["approved"]);
    read();
    process.env.AUTOPILOT = "plan";
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).toEqual({ started: false, reason: "First drafts start when the plan is confirmed." });
    process.env.AUTOPILOT = "off";
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "pursue")).toEqual({ started: false, reason: "First drafts are off." });
  });

  it("starts at the end of reading before any pursue decision, with no press and no authorization (D-519)", async () => {
    const { db, rfp, read } = seed(["approved"]);
    read();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).run();
    expect(draftingRefusal(db, rfp.rfp_id)).toBeNull();
    expect((await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).started).toBe(true);
  });

  it("never starts on a closed RFP, switch on or off", async () => {
    const { db, rfp, read } = seed(["approved"]);
    read();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).run();
    expect((await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).started).toBe(false);
    offBeforePursue();
    expect((await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).started).toBe(false);
  });

  it("does not start before the RFP may be drafted", async () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, rfp, read } = seed(["approved"]);
    read();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).run();
    expect((await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).started).toBe(false);
  });

  it("does not start on a pre-decision authorization alone: a person drafts there by choice", async () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, rfp, read } = seed(["approved"]);
    read();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).run();
    db.insert(S.pre_decision_work_authorizations)
      .values({ rfp_id: rfp.rfp_id, status: "active", permitted_task_types: [PRE_DECISION_DRAFTING_TASK], expiration_at: new Date(Date.now() + 86_400_000).toISOString(), decision_due_at: new Date(Date.now() + 86_400_000).toISOString(), authorized_by: "nikki.parker", effort_cap_hours: 4, escalation_owner_id: "nikki.parker" })
      .run();
    // The authorization lets a person draft...
    expect(draftingRefusal(db, rfp.rfp_id)).toBeNull();
    // ...and first drafts still wait for the pursue decision.
    expect(await startFirstDrafts(db, idle, rfp.rfp_id, "reading")).toEqual({ started: false, reason: "First drafts start after the pursue decision." });
    expect(db.select().from(S.jobs).all()).toHaveLength(0);
  });
});
