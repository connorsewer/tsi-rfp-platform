import { describe, expect, it, vi } from "vitest";
import type { AiGateway, AiRunResult } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

/**
 * End to end with the model mocked: a first-drafts run drafts every covered question,
 * and where the library covers one only in part, asks an expert for the fact the draft is missing.
 * Drafting and its checks are stubbed here; the expert question goes through the real `draftSmeQuestion`
 * against a gateway that never touches the network.
 */

vi.mock("./draft", async (original) => {
  const real = await original<typeof import("./draft")>();
  return {
    ...real,
    draftResponse: vi.fn(async (db: Db, _gateway: unknown, input: { rfp_id: string; requirement_id: string }) => {
      const missing = MISSING[input.requirement_id] ?? [];
      const run = db
        .insert(S.ai_runs)
        .values({ correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "stub", prompt_hash: input.requirement_id, schema_version: "1", status: "ok", cost_usd: 0.02, output: { result: { result: { open_questions: missing } } } })
        .returning()
        .get();
      const response_item = db.insert(S.response_items).values({ rfp_id: input.rfp_id, requirement_id: input.requirement_id, response_text: "A draft.", status: "drafted", ai_run_id: run.ai_run_id }).returning().get();
      return { status: "ok", response_item, retrieval_snapshot_id: null, ai_run_id: run.ai_run_id, rejected_source_ids: [], stale_source_ids: [], cost_usd: 0.02, input_tokens: 1, output_tokens: 1 };
    }),
  };
});
vi.mock("./check-answer", () => ({ checkAnswer: vi.fn(async () => ({ citations: { cost_usd: 0 }, governance: { cost_usd: 0 } })), isChecking: () => false }));

const MISSING: Record<string, string[]> = {};

const { asksWaiting, startFirstDrafts } = await import("./autopilot");
// Before step 2 of D-506: thin drafts ask an expert. Step 2 asks nothing (B3).
process.env.AUTOPILOT = "plan";

function gateway() {
  const asked: Array<{ requirement_id: string; open_question: string; domain: string }> = [];
  const gw = {
    async generate(task: { id: string }, input: { requirement_id: string; open_question: string; domain: string }): Promise<AiRunResult<unknown>> {
      expect(task.id).toBe("AI-TASK-011");
      asked.push(input);
      return {
        ai_run_id: "sme-run",
        output: { status: "ok", result: { domain: input.domain, subject: "Retention period", body: "Hello,\n\nHow long do we keep call recordings?\n\nThanks", what_is_needed: "x", why_it_matters: "y", suggested_due_days: 3 }, failure: null },
        provenance: { task_id: "AI-TASK-011", task_version: "1", provider: "openai", model_id: "stub", prompt_hash: "h", schema_version: "1", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: new Date().toISOString(), human_confirmed: false },
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
      };
    },
    async judge() {
      throw new Error("Not judged here.");
    },
  } as unknown as AiGateway;
  return { gw, asked };
}

async function finished(db: Db) {
  for (let i = 0; i < 200; i++) {
    const job = db.select().from(S.jobs).get();
    if (job && job.status !== "running" && job.status !== "queued") return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("The run never finished.");
}

describe("thin coverage asks the expert (AI plan 3.1)", () => {
  it("drafts every covered question and asks an expert only where the library covers one in part", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
    const levels = ["approved", "partial", "partial", "partial", "none"] as const;
    const qs = levels.map((_, i) =>
      db
        .insert(S.requirements)
        .values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `How is call data secured, part ${i}?`, normalized_requirement: `q${i}` })
        .returning()
        .get(),
    );
    db.insert(S.workflow_events)
      .values({ correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows: qs.map((q, i) => ({ r: q.requirement_id, l: levels[i], c: null, s: null })) } })
      .run();
    // 1.01 is thin and the draft names what it's missing; 1.02 is thin but the draft found everything;
    // 1.03 is thin and already has a question waiting; 1.00 is covered and asks nothing even with a gap.
    MISSING[qs[0].requirement_id] = ["Not asked: the library covers this well."];
    MISSING[qs[1].requirement_id] = ["How long are call recordings kept?"];
    MISSING[qs[3].requirement_id] = ["Who holds the keys?"];
    db.insert(S.sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: qs[3].requirement_id, domain: "information_security", subject: "s", body: "b", status: "awaiting_response" }).run();

    const { gw, asked } = gateway();
    const start = await startFirstDrafts(db, gw, rfp.rfp_id, "plan");
    expect(start).toMatchObject({ started: true });
    expect(db.select().from(S.jobs).get()!.payload).toMatchObject({ ask: [qs[1].requirement_id, qs[2].requirement_id], gaps: 1 });
    const job = await finished(db);

    expect(asked).toEqual([expect.objectContaining({ requirement_id: qs[1].requirement_id, open_question: "How long are call recordings kept?" })]);
    const questions = db.select().from(S.sme_questions).all().filter((q) => q.requirement_id === qs[1].requirement_id);
    expect(questions).toHaveLength(1);
    // Rule 8: drafted and waiting for a person, never sent.
    expect(questions[0].status).toBe("pending_dispatch_approval");
    expect(questions[0].response_item_id).toBeTruthy();
    expect(db.select().from(S.response_items).all()).toHaveLength(4);

    expect(job.status).toBe("succeeded");
    expect(job.progress_message).toContain("1 expert question to approve");
    expect(asksWaiting(db, job)).toBe(1);
    db.update(S.sme_questions).set({ status: "awaiting_response" }).run();
    expect(asksWaiting(db, job)).toBe(0);
  });
});
