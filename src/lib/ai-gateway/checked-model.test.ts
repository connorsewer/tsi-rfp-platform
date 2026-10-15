import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageModel } from "ai";
import { chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import { accounts, ai_runs, people } from "@/lib/domain/schema";
import { checkedModel } from "./checked-model";
import { SpendCeilingError } from "./contracts";
import { embedTexts } from "./embed";
import { generate } from "./gateway";
import { judge } from "./judge";
import { metadataExtractorTask } from "./tasks/metadata-extractor";

// One spend check, as model middleware before every step, and embed calling it directly.

const providerCalls = vi.fn();
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
vi.mock("./providers", async () => {
  const { MockLanguageModelV4 } = await import("ai/test");
  const { simulateReadableStream } = await import("ai");
  return {
    resolveModel: vi.fn(
      () =>
        new MockLanguageModelV4({
          modelId: "mock-model",
          doGenerate: async () => {
            providerCalls();
            return { content: [{ type: "text", text: "{}" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
          },
          doStream: async () => {
            providerCalls();
            return { stream: simulateReadableStream({ chunks: [{ type: "finish", finishReason: { unified: "stop", raw: undefined }, usage }] }) };
          },
        }),
    ),
  };
});

const embedManyMock = vi.fn();
vi.mock("ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("ai")>()), embedMany: (...args: unknown[]) => embedManyMock(...args) }));

let db: Db;
const ctx = { rfp_id: null, correlation_id: "turn-1", task_id: "AI-TASK-035", task_version: "1", kind: "generate" as const, model_id: "gpt-6-luna", prompt_hash: "h", schema_version: "1" };
const step = { prompt: [{ role: "user" as const, content: [{ type: "text" as const, text: "What is due this week?" }] }] };
const asJoanna = <T>(work: () => T) => chargeTo({ owner: "joanna.neal", via: "ask" }, work);
const refusedRows = () => db.select().from(ai_runs).all().filter((r) => r.status === "refused_ceiling");

beforeEach(() => {
  db = openDb(":memory:");
  // A writer: a week's $20. With no account a person reads as the demo super admin, whose allowance is a day's $50.
  const joanna = db.insert(people).values({ name: "Joanna Neal" }).returning().get();
  db.insert(accounts).values({ person_id: joanna.person_id, actor_id: "joanna.neal", role: "writer" }).run();
  providerCalls.mockReset();
  embedManyMock.mockReset();
  vi.stubEnv("AI_DEFAULT_PROVIDER", undefined);
  vi.stubEnv("OPENAI_SPEND_CEILING_USD", "100");
  vi.stubEnv("ANTHROPIC_SPEND_CEILING_USD", "100");
});
afterEach(() => vi.unstubAllEnvs());

describe("checkedModel", () => {
  it("checks the allowance before every step, so the last step of a long turn is refused once it is over", async () => {
    const model = checkedModel("openai", "gpt-6-luna", { ...ctx, spend_owner: "joanna.neal", via: "ask" }, db) as Exclude<LanguageModel, string>;
    await model.doGenerate(step);
    // The turn's earlier steps cost what was left of Joanna's week.
    db.insert(ai_runs).values({ ...ctx, provider: "openai", cost_usd: 19.9999, status: "ok", spend_owner: "joanna.neal", via: "ask" }).run();
    const err = await model.doGenerate(step).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SpendCeilingError);
    expect((err as SpendCeilingError).scope).toBe("person");
    // A streamed step is checked the same way.
    await expect(model.doStream(step)).rejects.toBeInstanceOf(SpendCeilingError);
    expect(providerCalls).toHaveBeenCalledTimes(1);
    expect(refusedRows()).toHaveLength(2);
    expect(refusedRows()[0]).toMatchObject({ spend_owner: "joanna.neal", via: "ask", correlation_id: "turn-1" });
  });

  it("lets a step through while there is room", async () => {
    const model = checkedModel("openai", "gpt-6-luna", ctx, db) as Exclude<LanguageModel, string>;
    await model.doGenerate(step);
    await model.doStream(step);
    expect(providerCalls).toHaveBeenCalledTimes(2);
  });
});

describe("generate, judge and embed go through the one check", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_SPEND_CEILING_USD", "0");
    vi.stubEnv("ANTHROPIC_SPEND_CEILING_USD", "0");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
  });

  it("generate writes refused_ceiling, charged to the person, and never calls the provider", async () => {
    const input = { documents: [{ source_object_type: "package_item" as const, source_object_id: "x", text: "solicitation text" }], field_names: [] };
    await expect(asJoanna(() => generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "g1" }, db))).rejects.toBeInstanceOf(SpendCeilingError);
    expect(refusedRows()).toEqual([expect.objectContaining({ kind: "generate", correlation_id: "g1", spend_owner: "joanna.neal", via: "ask" })]);
    // No error row besides the refusal: nothing was sent.
    expect(db.select().from(ai_runs).all()).toHaveLength(1);
    expect(providerCalls).not.toHaveBeenCalled();
  });

  it("the model judge writes refused_ceiling and never calls the provider", async () => {
    await expect(judge({ claim: "x" }, [{ kind: "noul", id: "supports", question: "Supported?" }], { rfp_id: null, correlation_id: "j1", adapter: "llm-fallback" }, db)).rejects.toBeInstanceOf(SpendCeilingError);
    expect(refusedRows()).toEqual([expect.objectContaining({ kind: "judge", judge_adapter: "llm-fallback", correlation_id: "j1", spend_owner: "system", via: null })]);
    expect(providerCalls).not.toHaveBeenCalled();
  });

  it("embed checks before each batch, writes refused_ceiling, and never calls the provider", async () => {
    await expect(asJoanna(() => embedTexts(["a passage"], { rfp_id: null, correlation_id: "e1" }, db))).rejects.toBeInstanceOf(SpendCeilingError);
    expect(refusedRows()).toEqual([expect.objectContaining({ kind: "embed", correlation_id: "e1", spend_owner: "joanna.neal" })]);
    expect(embedManyMock).not.toHaveBeenCalled();
  });
});
