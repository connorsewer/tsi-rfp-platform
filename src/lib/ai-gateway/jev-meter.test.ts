import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { JudgeCallLimitError, ensureJevAllowed, jevCallsToday } from "./spend";
import { currentJevModel, storedJudgeRead } from "./judge";
import { plainError } from "./plain-error";
import type { JudgeQuestion } from "./contracts";
import { judgePromptHash } from "./judge";

const Q: JudgeQuestion[] = [{ kind: "noul", id: "q", question: "Is it?" }];

function jevRow(db: ReturnType<typeof openDb>, opts: { at?: string; model?: string; state?: Record<string, unknown>; p?: number } = {}) {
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
      output: { answers: [{ kind: "noul", id: "q", probability: opts.p ?? 0.9 }] },
      error: null,
      ...(opts.at ? { generated_at: opts.at } : {}),
    })
    .run();
}

afterEach(() => {
  delete process.env.TYPESAFE_DAILY_CALL_LIMIT;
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
