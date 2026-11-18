import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installSdkWarnings } from "./sdk-warnings";

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const propertyNames = { type: "compatibility" as const, feature: "JSON Schema propertyNames", details: "OpenAI does not support JSON Schema propertyNames." };
const temperature = { type: "unsupported" as const, feature: "temperature", details: "temperature is not supported by this model and will be ignored" };

afterEach(() => {
  delete (globalThis as { AI_SDK_LOG_WARNINGS?: unknown }).AI_SDK_LOG_WARNINGS;
  vi.restoreAllMocks();
});

describe("installSdkWarnings", () => {
  it("drops the propertyNames warning and logs every other one as the SDK does", async () => {
    installSdkWarnings();
    const emitted = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const model = new MockLanguageModelV4({
      provider: "openai.responses",
      modelId: "gpt-6.1-sol",
      doGenerate: async () => ({ content: [{ type: "text", text: "ok" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [propertyNames, temperature] }),
    });
    await generateText({ model, prompt: "hi" });
    const texts = emitted.mock.calls.map((c) => String(c[0]));
    expect(texts.some((t) => t.includes("propertyNames"))).toBe(false);
    expect(texts).toContain(
      'AI SDK Warning (openai.responses / gpt-6.1-sol): The feature "temperature" is not supported. temperature is not supported by this model and will be ignored',
    );
  });
});
