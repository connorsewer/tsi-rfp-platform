import { describe, expect, it } from "vitest";
import { temperatureFor } from "./sampling";

describe("temperatureFor", () => {
  it("sends none to OpenAI's reasoning models", () => {
    for (const id of ["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-5", "gpt-5-mini", "o3", "o4-mini"]) expect(temperatureFor("openai", id, 0)).toBeUndefined();
  });
  it("keeps the task's for other models", () => {
    expect(temperatureFor("openai", "gpt-4.1", 0)).toBe(0);
    expect(temperatureFor("openai", "gpt-5-chat-latest", 0.2)).toBe(0.2);
    expect(temperatureFor("anthropic", "claude-opus-5-5", 0)).toBe(0);
  });
});
