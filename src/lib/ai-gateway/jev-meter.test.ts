import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { JEV_USD_PER_MTOK, JudgeCallLimitError, ensureJevAllowed, jevBatchLimit, jevCallsToday, jevCostUsd } from "./spend";
import { currentJevModel, judge, jevModel, storedJudgeRead } from "./judge";
import { jevView } from "@/lib/settings/settings-view";
import { eq } from "drizzle-orm";
import { plainError } from "./plain-error";
import type { JudgeQuestion } from "./contracts";
import { judgePromptHash } from "./judge";

const Q: JudgeQuestion[] = [{ kind: "noul", id: "q", question: "Is it?" }];

function jevRow(db: ReturnType<typeof openDb>, opts: { at?: string; model?: string; state?: Record<string, unknown>; p?: number; feature?: string } = {}) {
  db.insert(ai_runs)
    .values({
      rfp_id: null,
      correlation_id: "t",
      task_id: "JUDGE",
      task_version: "1.0.0",
      kind: "judge",
      provider: "openai",
      model_id: opts.model ?? "jev-1.13.0",
      tier: null,
      judge_adapter: "typesafe",
      prompt_hash: judgePromptHash(opts.state ?? { n: Math.random() }, Q),
      schema_version: "1",
      retrieval_snapshot_id: null,
      source_reference_ids: [],
      cost_usd: null,
      status: "ok",
      output: { answers: [{ kind: "noul", id: "q", probability: opts.p ?? 0.9 }], ...(opts.feature ? { feature: opts.feature } : {}) },
      error: null,
      ...(opts.at ? { generated_at: opts.at } : {}),
    })
    .run();
}

afterEach(() => {
  delete process.env.TYPESAFE_DAILY_CALL_LIMIT;
  delete process.env.TYPESAFE_MODEL;
  delete process.env.TYPESAFE_PRICE_PER_CALL_USD;
});

describe("Jev meter (AI plan phase 1)", () => {
  it("counts only the last 24 hours and refuses past the limit", () => {
    const db = openDb(":memory:");
    process.env.TYPESAFE_DAILY_CALL_LIMIT = "2";
    jevRow(db, { at: new Date(Date.now() - 2 * 86400_000).toISOString() });
    jevRow(db);
    expect(jevCallsToday(db)).toBe(1);
    expect(() => ensureJevAllowed(db)).not.toThrow();
    jevRow(db);
    expect(() => ensureJevAllowed(db)).toThrow(JudgeCallLimitError);
  });

  it("words the limit plainly", () => {
    expect(plainError(new JudgeCallLimitError(5, 5))).toMatch(/limit on AI checks/);
  });

  it("does not reuse a read from an older Jev once a newer one has answered", () => {
    const db = openDb(":memory:");
    const state = { claim: "TSI has 4,900 employees" };
    jevRow(db, { state, model: "jev-1.12.0", at: new Date(Date.now() - 60_000).toISOString() });
    expect(storedJudgeRead(db, state, Q)).not.toBeNull();
    const fresh = openDb(":memory:");
    jevRow(fresh, { state, model: "jev-1.12.0", at: new Date(Date.now() - 60_000).toISOString() });
    jevRow(fresh, { model: "jev-1.13.0" });
    expect(currentJevModel(fresh)).toBe("jev-1.13.0");
    expect(storedJudgeRead(fresh, state, Q)).toBeNull();
  });
});

describe("Jev audit groundwork", () => {
  it("keeps a share of the day's reads for live RFP work: batch work stops first", () => {
    const db = openDb(":memory:");
    process.env.TYPESAFE_DAILY_CALL_LIMIT = "4";
    expect(jevBatchLimit()).toBe(3);
    for (let i = 0; i < 3; i++) jevRow(db);
    expect(() => ensureJevAllowed(db, true)).toThrow(JudgeCallLimitError);
    expect(() => ensureJevAllowed(db)).not.toThrow();
  });

  it("asks for the pinned Jev version unless the environment names another", () => {
    expect(jevModel()).toBe("jev-1.13.0");
    process.env.TYPESAFE_MODEL = "jev-1.14.0";
    expect(jevModel()).toBe("jev-1.14.0");
  });

  it("prices a read by its input tokens, or at a set price per call", () => {
    expect(jevCostUsd(1_000_000)).toBeCloseTo(JEV_USD_PER_MTOK);
    process.env.TYPESAFE_PRICE_PER_CALL_USD = "0.001";
    expect(jevCostUsd(1_000_000)).toBe(0.001);
  });

  it("logs a refused read once, with the feature that asked, and never sends it", async () => {
    const db = openDb(":memory:");
    process.env.TYPESAFE_DAILY_CALL_LIMIT = "1";
    jevRow(db);
    const ask = () => judge({ text: "x" }, Q, { rfp_id: null, correlation_id: "t", adapter: "typesafe", feature: "library_refine" }, db);
    await expect(ask()).rejects.toThrow(JudgeCallLimitError);
    await expect(ask()).rejects.toThrow(JudgeCallLimitError);
    const refused = db.select().from(ai_runs).where(eq(ai_runs.status, "refused_ceiling")).all();
    expect(refused).toHaveLength(1);
    expect(refused[0].output).toEqual({ feature: "library_refine" });
  });

  it("counts the day's reads by the feature that asked", () => {
    const db = openDb(":memory:");
    jevRow(db, { feature: "citation" });
    jevRow(db, { feature: "citation" });
    jevRow(db, { feature: "rerank" });
    jevRow(db);
    const view = jevView(db);
    expect(view.calls).toBe(4);
    expect(view.by_feature).toEqual([
      { feature: "citation", calls: 2 },
      { feature: "rerank", calls: 1 },
      { feature: "unlabelled", calls: 1 },
    ]);
  });
});
