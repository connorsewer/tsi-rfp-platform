import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import type { RunMode } from "./run";
import { Scenario } from "./scenario";
import { scoreScenario } from "./score";

// Each scenario runs on its own database in memory. SQLite holds it outside the JavaScript heap, so the garbage
// collector does not see it and frees it late: on 12-03 eval:ci kept every one of 424 scenarios open, about 27 MB
// each, reached 9.8 GB and lost its 16 GB GitHub runner. Scoring a scenario must close its database.

const opened = vi.hoisted(() => [] as Db[]);
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  return { ...real, openDb: (...args: Parameters<typeof real.openDb>) => opened[opened.push(real.openDb(...args)) - 1] };
});

vi.setConfig({ testTimeout: 30_000 });

const usage = { inputTokens: { total: 1_000, noCache: 1_000, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 100, text: 100, reasoning: 0 } };
const saying = (text: string): RunMode => ({
  kind: "model",
  model: () =>
    new MockLanguageModelV4({
      provider: "openai",
      modelId: "gpt-6-sol",
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: text },
            { type: "text-end", id: "t" },
            { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
          ],
          initialDelayInMs: null,
          chunkDelayInMs: null,
        }),
      }),
    }),
});
const scenario = (s: Partial<Scenario>): Scenario => Scenario.parse({ id: "S1-90", step: 1, class: "read", who: "W1", where: "/rfps/{DRAFT}/plan", say: ["Who owns section 3?"], expect: [], ...s });

afterEach(() => {
  opened.length = 0;
});

describe("scoring a scenario", () => {
  it("checks the run, then closes the database it ran on", async () => {
    const { result, run } = await scoreScenario(scenario({ expect: [{ status: "done" }, { says: { all: ["Wyn"] } }] }), saying("Wyn owns it."));
    expect(result).toMatchObject({ id: "S1-90", outcome: "pass", turns: 1 });
    expect(run.turns).toHaveLength(1);
    expect("db" in run).toBe(false);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((db) => db.$client.open)).toEqual(opened.map(() => false));
  });

  it("closes the database when a check throws", async () => {
    await expect(scoreScenario(scenario({ expect: [{ says: { all: ["{CLOSED#99}"] } }] }), saying("Wyn owns it."))).rejects.toThrow("Unknown token {CLOSED#99}.");
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.map((db) => db.$client.open)).toEqual(opened.map(() => false));
  });
});
