import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { SpendCeilingError } from "./contracts";
import { NoObjectGeneratedError } from "ai";
import { GenerateError, MODEL_CALL_MAX_RETRIES, generate } from "./gateway";
import { DEFAULT_PRICES, MODEL_CATALOG, modelMismatch } from "./settings";
import { actualCostUsd, estimateCostUsd } from "./spend";
import { metadataExtractorTask } from "./tasks/metadata-extractor";
import { pictureReaderTask } from "./tasks/picture-reader";
import { PICTURE_PROMPT_CHARS, promptText } from "./checked-model";
import { TASK_SCHEMA_VERSION } from "./task-schemas";

// The provider's model. Its doGenerate is the call that would leave the building.
const providerCalls = vi.fn();
vi.mock("./providers", async () => {
  const { MockLanguageModelV4 } = await import("ai/test");
  return {
    resolveModel: vi.fn(
      () =>
        new MockLanguageModelV4({
          modelId: "mock-model",
          doGenerate: async () => {
            providerCalls();
            return { content: [], finishReason: { unified: "stop", raw: undefined }, usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } }, warnings: [] };
          },
        }),
    ),
  };
});

// The canned answer stands in for the model's; like the real generateObject, each attempt still goes
// through the model first, so the spend check (model middleware, D-182) runs where it does in production.
const generateObjectMock = vi.fn();
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateObject: async (args: { model: { doGenerate: (o: unknown) => Promise<unknown> } }) => {
      await args.model.doGenerate({ prompt: [] });
      return generateObjectMock(args);
    },
  };
});

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
  generateObjectMock.mockReset();
  providerCalls.mockReset();
  delete process.env.ANTHROPIC_SPEND_CEILING_USD;
  // The cloud environment sets these; the tests run against the default provider and its ceiling.
  vi.stubEnv("AI_DEFAULT_PROVIDER", undefined);
  vi.stubEnv("OPENAI_SPEND_CEILING_USD", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const input = { documents: [{ source_object_type: "package_item" as const, source_object_id: "x", text: "solicitation text" }], field_names: [] };

describe("gateway.generate", () => {
  it("throws SpendCeilingError and writes a refused_ceiling row without calling the provider", async () => {
    process.env.ANTHROPIC_SPEND_CEILING_USD = "0.0001";

    await expect(generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c1" }, db)).rejects.toBeInstanceOf(SpendCeilingError);

    expect(providerCalls).not.toHaveBeenCalled();
    expect(generateObjectMock).not.toHaveBeenCalled();
    const rows = db.select().from(ai_runs).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("refused_ceiling");
    expect(rows[0].correlation_id).toBe("c1");
  });

  it("records an ai_runs row with prompt_hash, schema_version, and human_confirmed false in the envelope", async () => {
    generateObjectMock.mockResolvedValue({
      object: { status: "ok", result: { fields: [] }, failure: null },
      usage: { inputTokens: 120, outputTokens: 40 },
    });

    const result = await generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c2" }, db);

    expect(result.provenance.human_confirmed).toBe(false);
    expect(result.provenance.schema_version).toBe(TASK_SCHEMA_VERSION);
    expect(result.provenance.prompt_hash).toMatch(/^[0-9a-f]{64}$/);

    const row = db.select().from(ai_runs).where(eq(ai_runs.ai_run_id, result.ai_run_id)).get();
    expect(row).toBeDefined();
    expect(row?.prompt_hash).toBe(result.provenance.prompt_hash);
    expect(row?.schema_version).toBe(TASK_SCHEMA_VERSION);
    expect(row?.status).toBe("ok");
  });

  it("bounds every call with a timeout and one retry", async () => {
    generateObjectMock.mockResolvedValue({ object: { status: "ok", result: { fields: [] }, failure: null }, usage: { inputTokens: 1, outputTokens: 1 } });
    await generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c3" }, db);
    const call = generateObjectMock.mock.calls[0][0];
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    expect(call.maxRetries).toBe(MODEL_CALL_MAX_RETRIES);
  });

  it("counts the tokens of both failed schema attempts, so cost is not null", async () => {
    const failed = () =>
      new NoObjectGeneratedError({
        message: "bad shape",
        cause: new Error("fields: expected array"),
        text: "{}",
        response: { id: "r", timestamp: new Date(), modelId: "m" },
        usage: { inputTokens: 1000, outputTokens: 200 } as never,
        finishReason: "stop",
      });
    generateObjectMock.mockRejectedValueOnce(failed()).mockRejectedValueOnce(failed());

    const err = await generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c4" }, db).catch((e) => e);
    expect(err).toBeInstanceOf(GenerateError);
    expect(err.message).toMatch(/did not fit the expected shape/);
    const row = db.select().from(ai_runs).where(eq(ai_runs.correlation_id, "c4")).get()!;
    expect(row.status).toBe("schema_invalid");
    expect(row.input_tokens).toBe(2000);
    expect(row.output_tokens).toBe(400);
    expect(row.cost_usd).toBeGreaterThan(0);
  });
});

describe("prompt caching (D-128)", () => {
  it("marks the instructions for Anthropic's cache and bills a cached read at the cache price", async () => {
    generateObjectMock.mockResolvedValue({
      object: { status: "ok", result: { fields: [] }, failure: null },
      usage: { inputTokens: 10_000, outputTokens: 100, inputTokenDetails: { cacheReadTokens: 8_000, cacheWriteTokens: 0 } },
    });
    await generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "k1" }, db);
    const call = generateObjectMock.mock.calls[0][0];
    expect(call.instructions).toMatchObject({ role: "system", providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } });
    const row = db.select().from(ai_runs).where(eq(ai_runs.correlation_id, "k1")).get()!;
    const price = DEFAULT_PRICES[row.model_id];
    expect(row.cost_usd).toBeCloseTo((2_000 * price.input_per_million_usd + 8_000 * price.cache_read_per_million_usd! + 100 * price.output_per_million_usd) / 1_000_000, 10);
    expect(row.cost_usd!).toBeLessThan(actualCostUsd(10_000, 100, price, { read: 0, write: 0 })!);
    expect((row.output as { cache?: unknown }).cache).toEqual({ read: 8_000, write: 0 });
  });

  it("bills a cache price the table lacks at the input price, and a write at its own", () => {
    const price = { input_per_million_usd: 2, output_per_million_usd: 10 };
    expect(actualCostUsd(1_000_000, 0, price, { read: 500_000, write: 0 })).toBe(2);
    expect(actualCostUsd(1_000_000, 0, { ...price, cache_write_per_million_usd: 2.5 }, { read: 0, write: 1_000_000 })).toBe(2.5);
  });

  it("bills a long prompt at the long-prompt prices on a model priced by prompt length", () => {
    const haiku = MODEL_CATALOG.anthropic.find((m) => m.model_id === "claude-haiku-5-5")!;
    expect(actualCostUsd(100_000, 1_000_000, haiku)).toBeCloseTo(0.01 + 0.5);
    expect(actualCostUsd(200_000, 1_000_000, haiku)).toBeCloseTo(0.1 + 2.5);
    expect(actualCostUsd(200_000, 0, haiku, { read: 200_000, write: 0 })).toBeCloseTo(0.01);
    expect(estimateCostUsd(200_000, 1_000_000, haiku)).toBeCloseTo(0.1 + 2.5);
  });
});

describe("modelMismatch", () => {
  it("refuses a model id that belongs to another provider, and allows the provider's own", () => {
    expect(modelMismatch("anthropic", "gpt-6-sol", "reasoning")).toContain("claude-opus-5-5");
    expect(modelMismatch("anthropic", "o4-mini", "fast")).not.toBeNull();
    expect(modelMismatch("openai", "claude-haiku-4-5-20251001", "fast")).toContain("gpt-6-luna");
    expect(modelMismatch("anthropic", "claude-fable-5-1", "reasoning")).toBeNull();
    expect(modelMismatch("openai", "gpt-5-nano", "fast")).toBeNull();
    expect(modelMismatch("azure", "gpt-5-nano", "fast")).toBeNull();
  });
});

describe("gateway.generate with a picture (D-234)", () => {
  const read = (data: Uint8Array) =>
    generate(pictureReaderTask, { name: "Org chart.png", image: { data, mediaType: "image/webp" } }, { rfp_id: null, correlation_id: "p1" }, db);

  it("sends the picture after the words in one user message, and hashes it into the prompt", async () => {
    generateObjectMock.mockResolvedValue({ object: { status: "ok", result: { description: "An org chart.", words: "Pat Lee" }, failure: null }, usage: { inputTokens: 10, outputTokens: 5 } });
    await read(new Uint8Array([1, 2, 3]));
    const args = generateObjectMock.mock.calls[0][0] as { prompt?: unknown; messages: { role: string; content: { type: string; image?: Uint8Array; mediaType?: string }[] }[] };
    expect(args.prompt).toBeUndefined();
    expect(args.messages).toHaveLength(1);
    expect(args.messages[0].content.map((c) => c.type)).toEqual(["text", "image"]);
    expect(args.messages[0].content[1]).toMatchObject({ mediaType: "image/webp" });
    await read(new Uint8Array([4, 5, 6]));
    const hashes = db.select({ h: ai_runs.prompt_hash }).from(ai_runs).all().map((r) => r.h);
    expect(new Set(hashes).size).toBe(2);
  });

  it("counts a picture as a fixed share of the prompt, not as its bytes written out", () => {
    const big = new Uint8Array(500_000);
    const text = promptText({ prompt: [{ role: "user", content: [{ type: "file", data: big, mediaType: "image/webp" }] }], tools: undefined, responseFormat: undefined } as never);
    expect(text.length).toBeLessThan(PICTURE_PROMPT_CHARS + 500);
  });
});
