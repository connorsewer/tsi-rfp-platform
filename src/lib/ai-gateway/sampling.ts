import type { AiProvider } from "@/lib/domain/enums";

/**
 * The temperature a call sends, or none. OpenAI's reasoning models (the o-series, GPT-5 and later,
 * which is every model the tiers name) take no temperature: the SDK drops it and logs a warning at
 * error level on every call, which buried real errors in the live log. Other models keep the task's.
 */
export function temperatureFor(provider: AiProvider, modelId: string, temperature: number): number | undefined {
  if (provider === "openai" && /^(o\d|gpt-([5-9]|\d{2}))/.test(modelId) && !/-chat/.test(modelId)) return undefined;
  return temperature;
}
