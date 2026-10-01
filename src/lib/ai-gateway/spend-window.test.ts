import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { SpendCeilingError } from "./contracts";
import { setSpendWindowStart } from "./settings";
import { ensureSpendAllowed, spendWindowStart, weekStart } from "./spend";

describe("weekStart (D-158)", () => {
  it("is Monday 00:00 on TSI's clock", () => {
    expect(weekStart(new Date("2026-09-30T15:00:00Z")).toISOString()).toBe("2026-09-28T04:00:00.000Z");
    // Sunday 22:00 in New York is still the week that began on the 28th.
    expect(weekStart(new Date("2026-10-05T02:00:00Z")).toISOString()).toBe("2026-09-28T04:00:00.000Z");
    expect(weekStart(new Date("2026-10-05T04:30:00Z")).toISOString()).toBe("2026-10-05T04:00:00.000Z");
    // Standard time: midnight is 05:00 UTC.
    expect(weekStart(new Date("2026-12-02T12:00:00Z")).toISOString()).toBe("2026-11-30T05:00:00.000Z");
  });

  it("lets a later stored start (a data pack) win over Monday", () => {
    const now = new Date("2026-09-30T15:00:00Z");
    expect(spendWindowStart("2026-09-29T10:00:00.000Z", now)).toBe("2026-09-29T10:00:00.000Z");
    expect(spendWindowStart("2026-09-01T00:00:00.000Z", now)).toBe("2026-09-28T04:00:00.000Z");
    expect(spendWindowStart(null, now)).toBe("2026-09-28T04:00:00.000Z");
  });
});

describe("ensureSpendAllowed counts this week only", () => {
  let db: Db;
  const ctx = { rfp_id: null, correlation_id: "c", task_id: "AI-TASK-003", task_version: "1", kind: "generate" as const, model_id: "m", prompt_hash: "h", schema_version: "1" };
  const run = (generated_at: string, cost_usd: number) =>
    db.insert(ai_runs).values({ ...ctx, provider: "openai", tier: null, judge_adapter: null, retrieval_snapshot_id: null, source_reference_ids: [], input_tokens: 0, output_tokens: 0, cost_usd, latency_ms: 0, status: "ok", output: null, error: null, generated_at }).run();

  beforeEach(() => {
    db = openDb(":memory:");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-30T15:00:00Z"));
    vi.stubEnv("OPENAI_SPEND_CEILING_USD", "10");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("ignores last week's spend", async () => {
    run("2026-09-27T12:00:00.000Z", 50);
    await expect(ensureSpendAllowed("openai", 1, ctx, db)).resolves.toBeUndefined();
  });

  it("refuses once this week's spend would cross the ceiling", async () => {
    run("2026-09-28T12:00:00.000Z", 9.5);
    await expect(ensureSpendAllowed("openai", 1, ctx, db)).rejects.toBeInstanceOf(SpendCeilingError);
  });

  it("starts from a data pack's start when it is later in the week", async () => {
    run("2026-09-28T12:00:00.000Z", 9.5);
    await setSpendWindowStart("2026-09-29T00:00:00.000Z", db);
    await expect(ensureSpendAllowed("openai", 1, ctx, db)).resolves.toBeUndefined();
  });
});
