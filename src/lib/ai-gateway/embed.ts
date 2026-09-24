import { createHash } from "node:crypto";
import { createOpenAI } from "@ai-sdk/openai";
import { embedMany } from "ai";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiProvider } from "@/lib/domain/enums";
import { ai_runs } from "@/lib/domain/schema";
import { ProviderNotConfiguredError } from "./providers";
import { ensureSpendAllowed, estimateInputTokens } from "./spend";
import { callLimits } from "./gateway";

/**
 * D-081. Meaning vectors through the Vercel AI SDK (`embedMany`), with the same spend ceiling and
 * `ai_runs` row as every other call (kind `embed`, task AI-TASK-014). OpenAI is the only provider
 * with an embedding model here (Anthropic has none), so embeddings stay on OpenAI whatever the
 * drafting tiers use. Every vector records its model and size, so a change of model means a
 * re-embed, never a mix. Text sent is library text drafting already sends to the same provider.
 */

export const EMBEDDING = {
  provider: "openai" as AiProvider,
  model_id: "text-embedding-3-small",
  /** Shortened (the model supports it natively); 512 keeps 3,200 answers at about 6.6 MB. */
  dimensions: 512,
  input_per_million_usd: 0.02,
};

/** The model's input limit is 8,191 tokens; callers trim well below it. */
export const MAX_EMBED_CHARS = 8_000;
/** One API call carries at most this many texts. */
const BATCH = 96;

export interface EmbedContext {
  rfp_id: string | null;
  correlation_id: string;
}

export type Embedder = (texts: string[], ctx: EmbedContext) => Promise<Float32Array[]>;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Embeds texts in batches. Throws SpendCeilingError before a call the ceiling refuses. */
export async function embedTexts(texts: string[], ctx: EmbedContext, db: Db = getDb()): Promise<Float32Array[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new ProviderNotConfiguredError("openai", "OPENAI_API_KEY");
  const model = createOpenAI({ apiKey }).embedding(EMBEDDING.model_id);
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const values = texts.slice(i, i + BATCH).map((t) => t.slice(0, MAX_EMBED_CHARS) || " ");
    const promptHash = sha256(values.join("\u0000"));
    const estimate = (estimateInputTokens(values.join(" ")) / 1_000_000) * EMBEDDING.input_per_million_usd;
    const base = { rfp_id: ctx.rfp_id, correlation_id: ctx.correlation_id, task_id: "AI-TASK-014", task_version: "1.0.0", kind: "embed" as const, model_id: EMBEDDING.model_id, prompt_hash: promptHash, schema_version: `dims-${EMBEDDING.dimensions}` };
    await ensureSpendAllowed(EMBEDDING.provider, estimate, base, db);
    const t0 = performance.now();
    let status: "ok" | "error" = "ok";
    let error: string | null = null;
    let tokens = 0;
    try {
      const result = await embedMany({ model, values, providerOptions: { openai: { dimensions: EMBEDDING.dimensions } }, ...callLimits(60_000) });
      tokens = result.usage?.tokens ?? 0;
      out.push(...result.embeddings.map((e) => Float32Array.from(e)));
    } catch (err) {
      status = "error";
      error = err instanceof Error ? err.message : String(err);
    }
    await db.insert(ai_runs).values({
      ...base,
      provider: EMBEDDING.provider,
      tier: null,
      judge_adapter: null,
      retrieval_snapshot_id: null,
      source_reference_ids: [],
      input_tokens: tokens,
      output_tokens: 0,
      cost_usd: (tokens / 1_000_000) * EMBEDDING.input_per_million_usd,
      latency_ms: Math.round(performance.now() - t0),
      status,
      output: { count: values.length },
      error,
    });
    if (status === "error") throw new Error(`The embedding call failed: ${error}`);
  }
  return out;
}

export const embedder: Embedder = (texts, ctx) => embedTexts(texts, ctx);
