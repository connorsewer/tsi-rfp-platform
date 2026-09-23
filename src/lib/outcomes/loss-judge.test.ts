import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import { lossThemes } from "./lessons";
import { LOSS_QUESTIONS, readLossThemes } from "./loss-judge";
import type { TrackRecord } from "./outcomes";

const LATE = "Submitted two hours after the deadline because of a portal outage.";

function stub(probs: Record<string, number>, calls: JudgeQuestion[][] = []): Pick<AiGateway, "judge"> {
  return {
    async judge(_state, questions): Promise<JudgeResult> {
      calls.push(questions);
      return {
        adapter: "typesafe",
        calibrated: true,
        answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: probs[q.id] ?? 0.1 })),
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
        ai_run_id: "stub",
      };
    },
  };
}

const record = (reasons: string[]): TrackRecord => ({
  issuer: { won: 0, lost: reasons.length, other: 0 },
  line_of_business: { won: 0, lost: reasons.length, other: 0 },
  lines: reasons.map((reason, i) => ({ rfp_id: `r${i}`, rfp_name: `R${i}`, issuer_name: "I", final_outcome: "lost", same_issuer: true, same_line: true, reason, what_to_change: null, awarded_to: null })),
});

describe("readLossThemes (D-040)", () => {
  it("reads each loss once with one question per theme", async () => {
    const db = openDb(":memory:");
    const calls: JudgeQuestion[][] = [];
    const reads = await readLossThemes(db, stub({ compliance: 0.95 }, calls), [LATE, LATE], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.get(LATE)).toEqual(["compliance"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].map((q) => q.id)).toEqual(["price", "incumbent", "experience", "compliance", "approach"]);
  });

  it("reuses a stored read and makes no new call when told not to", async () => {
    const db = openDb(":memory:");
    db.insert(ai_runs)
      .values({
        correlation_id: "c",
        task_id: "JUDGE",
        task_version: "1.0.0",
        kind: "judge",
        provider: "openai",
        model_id: "jev",
        judge_adapter: "typesafe",
        prompt_hash: judgePromptHash({ loss_reason: LATE }, LOSS_QUESTIONS),
        schema_version: "1",
        status: "ok",
        output: { answers: [{ kind: "noul", id: "incumbent", probability: 0.9 }] },
      })
      .run();
    const calls: JudgeQuestion[][] = [];
    const reads = await readLossThemes(db, stub({}, calls), [LATE, "Lost on cost."], { rfp_id: null, correlation_id: "c", read_new: false });
    expect(reads.get(LATE)).toEqual(["incumbent"]);
    expect(reads.has("Lost on cost.")).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("calls a loss with no theme over the line other", async () => {
    const reads = await readLossThemes(openDb(":memory:"), stub({}), ["No feedback given."], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.get("No feedback given.")).toEqual(["other"]);
  });
});

describe("lossThemes with Jev's reads", () => {
  it("uses Jev's themes where it has them and the keyword rules elsewhere", () => {
    const r = record([LATE, "Lost on cost."]);
    // The keyword rules miss the late submission.
    expect(lossThemes(r)).toEqual([
      { theme: "other", count: 1 },
      { theme: "price", count: 1 },
    ]);
    expect(lossThemes(r, new Map([[LATE, ["compliance" as const]]]))).toEqual([
      { theme: "compliance", count: 1 },
      { theme: "price", count: 1 },
    ]);
  });

  it("keeps the keyword themes when the judge is down", async () => {
    const reads = await readLossThemes(openDb(":memory:"), { judge: async () => Promise.reject(new Error("down")) }, [LATE], { rfp_id: null, correlation_id: "c", read_new: true });
    expect(reads.size).toBe(0);
  });
});
