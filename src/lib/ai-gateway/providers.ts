import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { AiProvider } from "@/lib/domain/enums";
import { installSdkWarnings } from "./sdk-warnings";
import { streamingFetch, streamingOn } from "./stream-fetch";

installSdkWarnings();

/**
 * Provider registry (work order item 1). Keys come from env only, read lazily
 * per call (never cached, never logged). A missing key throws this typed error
 * instead of crashing at import time or failing deep inside the AI SDK.
 */
export class ProviderNotConfiguredError extends Error {
  constructor(
    public provider: AiProvider,
    public missingEnvVar: string,
  ) {
    super(`${provider} is not configured: set ${missingEnvVar} in .env`);
    this.name = "ProviderNotConfiguredError";
  }
}

/**
 * Given (provider, model_id), returns a Vercel AI SDK language model. Only `checkedModel` calls
 * this, so every call meets the spend check first (D-182, `spend-guard.test.ts`).
 */
export function resolveModel(provider: AiProvider, modelId: string): Exclude<LanguageModel, string> {
  switch (provider) {
    case "anthropic": {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new ProviderNotConfiguredError("anthropic", "ANTHROPIC_API_KEY");
      return createAnthropic({ apiKey })(modelId);
    }
    case "openai": {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) throw new ProviderNotConfiguredError("openai", "OPENAI_API_KEY");
      return createOpenAI({ apiKey, ...(streamingOn() ? { fetch: streamingFetch() } : {}) })(modelId);
    }
    case "azure": {
      const apiKey = process.env.AZURE_API_KEY;
      const resourceName = process.env.AZURE_RESOURCE_NAME;
      if (!apiKey || !resourceName) throw new ProviderNotConfiguredError("azure", "AZURE_API_KEY / AZURE_RESOURCE_NAME");
      return createAzure({ apiKey, resourceName })(modelId);
    }
    case "google": {
      const apiKey = process.env.GOOGLE_API_KEY;
      if (!apiKey) throw new ProviderNotConfiguredError("google", "GOOGLE_API_KEY");
      return createGoogleGenerativeAI({ apiKey })(modelId);
    }
  }
}
