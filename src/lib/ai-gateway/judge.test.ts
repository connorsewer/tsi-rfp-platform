import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import { JudgeUnavailableError, fromTypesafeScore, jevCalibrated, judge, judgeAdapter, scoreCriteria } from "./judge";

vi.mock("./providers", () => ({
  resolveModel: vi.fn(() => ({ modelId: "mock-model" })),
}));

const generateObjectMock = vi.fn();
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateObject: (...args: unknown[]) => generateObjectMock(...args) };
});

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
  generateObjectMock.mockReset();
});

describe("judge (llm-fallback adapter)", () => {
  it("returns calibrated: false with a mocked model returning a valid answer array", async () => {
    generateObjectMock.mockResolvedValue({
      object: { answers: [{ kind: "noul", id: "supports", probability: 0.9 }] },
      usage: { inputTokens: 80, outputTokens: 20 },
    });

    const result = await judge(
      { claim: "x", source_passage: "y" },
      [{ kind: "noul", id: "supports", question: "Does the source support the claim?" }],
      { rfp_id: null, correlation_id: "c1", adapter: "llm-fallback" },
      db,
    );

    expect(result.adapter).toBe("llm-fallback");
    expect(result.calibrated).toBe(false);
    expect(result.answers).toEqual([{ kind: "noul", id: "supports", probability: 0.9 }]);
    expect(result.ai_run_id).toBeTruthy();
  });
});

describe("judge (typesafe score mapping)", () => {
  const q = { kind: "score" as const, id: "fit", question: "How well does it fit?", scale: { min: 1, max: 5, labels: ["none", "weak", "partial", "good", "exact"] } };
  it("builds one criterion per level and shifts the 0-based score back to the contract scale", () => {
    expect(scoreCriteria(q)).toEqual(["none", "weak", "partial", "good", "exact"]);
    expect(scoreCriteria({ ...q, scale: { min: 1, max: 3 } })).toEqual(["level 1", "level 2", "level 3"]);
    const mapped = fromTypesafeScore(q, { score: 2.4, confidence: 0.7, probabilities: { "0": 0.1, "1": 0.1, "2": 0.3, "3": 0.4, "4": 0.1 } });
    expect(mapped.score).toBeCloseTo(3.4);
    expect(mapped.probabilities).toEqual({ "1": 0.1, "2": 0.1, "3": 0.3, "4": 0.4, "5": 0.1 });
  });
});

describe("jevCalibrated (backlog M11)", () => {
  const qs = [
    { kind: "noul" as const, id: "supports", question: "Supported?" },
    { kind: "choice" as const, id: "domain", question: "Which area?", options: ["legal", "security"] },
    { kind: "score" as const, id: "fit", question: "Fit?", scale: { min: 1, max: 5 } },
  ];
  const noul = { kind: "noul" as const, id: "supports", probability: 0.82 };
  const pick = { kind: "choice" as const, id: "domain", choice: "security", probabilities: { legal: 0.1, security: 0.9 } };
  const fit = { kind: "score" as const, id: "fit", score: 3.4 };
  const whole = [noul, pick, fit];
  it("is calibrated when every answer came back whole", () => {
    expect(jevCalibrated(qs, whole)).toBe(true);
  });
  it("is estimated when a probability, choice or score is out of shape", () => {
    expect(jevCalibrated(qs, [{ ...noul, probability: Number.NaN }, pick, fit])).toBe(false);
    expect(jevCalibrated(qs, [noul, { ...pick, choice: "pricing" }, fit])).toBe(false);
    expect(jevCalibrated(qs, [noul, pick, { ...fit, score: 7 }])).toBe(false);
    expect(jevCalibrated(qs, whole.slice(0, 2))).toBe(false);
  });
});

describe("judgeAdapter (D-159)", () => {
  it("uses Jev whenever its key is set", () => {
    expect(judgeAdapter({ TYPESAFE_API_KEY: "k", RAILWAY_ENVIRONMENT_NAME: "production" })).toBe("typesafe");
  });
  it("never swaps in the stand-in on a hosted copy without a key", () => {
    expect(judgeAdapter({ RAILWAY_ENVIRONMENT_NAME: "production" })).toBeNull();
    expect(judgeAdapter({ RAILWAY_ENVIRONMENT_NAME: "staging" })).toBeNull();
  });
  it("keeps the stand-in for local work, or when a hosted copy turns it on", () => {
    expect(judgeAdapter({})).toBe("llm-fallback");
    expect(judgeAdapter({ RAILWAY_ENVIRONMENT_NAME: "production", JUDGE_FALLBACK: "on" })).toBe("llm-fallback");
  });
  it("refuses the read instead of judging when no judge is available", async () => {
    vi.stubEnv("TYPESAFE_API_KEY", "");
    vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "production");
    try {
      await expect(judge({ a: 1 }, [], { rfp_id: null, correlation_id: "t" }, {} as never)).rejects.toBeInstanceOf(JudgeUnavailableError);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
