import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { actSpend, turnSpend } from "./spend";

// WO-ask step 2 (S2b): the drafter answer_revise runs is charged under the turn's id, so the turn's meter counts it.

function seed() {
  const db = openDb(":memory:");
  const base = { task_version: "1", provider: "openai" as const, model_id: "m", prompt_hash: "h", schema_version: "1", latency_ms: 900, generated_at: "2026-10-09T08:00:00.000Z", kind: "generate" as const, tier: "reasoning" as const };
  const run = (correlation_id: string, task_id: string, cost_usd: number, extra: Partial<typeof S.ai_runs.$inferInsert> = {}) =>
    db.insert(S.ai_runs).values({ ...base, correlation_id, task_id, status: "ok", cost_usd, ...extra }).run();
  return { db, run };
}

describe("what a turn's acts spent", () => {
  it("counts the turn's runs from other tasks, not its own steps, another turn's, or a refused or judge call", () => {
    const { db, run } = seed();
    run("turn-1", "AI-TASK-ASK", 0.03);
    run("turn-1", "AI-TASK-009", 0.02);
    run("turn-1", "AI-TASK-009", 0.01);
    run("turn-1", "AI-TASK-009", 0.5, { status: "refused_ceiling" });
    run("turn-1", "JUDGE", 0.4, { judge_adapter: "typesafe" });
    run("turn-2", "AI-TASK-009", 0.07);
    expect(actSpend(db, "turn-1", "AI-TASK-ASK")).toBe(0.03);
    expect(actSpend(db, "turn-3", "AI-TASK-ASK")).toBe(0);
    // The turn's whole spend still counts both, as the allowance does.
    expect(turnSpend(db, ["turn-1"]).get("turn-1")).toBe(0.06);
  });
});
