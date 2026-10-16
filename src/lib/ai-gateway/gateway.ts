import { createHash, randomUUID } from "node:crypto";
import { sha256Hex } from "@/lib/text/hash";
import { keepPrompt } from "./prompts";
import { NoObjectGeneratedError, generateObject, type LanguageModel } from "ai";
import type { Db } from "@/lib/domain/db";
import type { AiProvider, ModelTier } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { SpendCeilingError, type AiRunResult, type AiTask, type GenerateOptions, type ProvenanceEnvelope } from "./contracts";
import { TASK_SCHEMA_VERSION } from "./task-schemas";
import { checkedModel } from "./checked-model";
import { getPrices, getTiers, priceFor } from "./settings";
import { detectInjectionHints } from "./trust-boundary";
import { temperatureFor } from "./sampling";
import { actualCostUsd, chargeOf } from "./spend";
import { recordEvent } from "@/lib/domain/events";

const PROVIDER_NAME: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", azure: "Azure", google: "Google" };

/** Thrown by `generate` when the model output never validated, or the provider call failed. Logged first. */
export class GenerateError extends Error {
  constructor(
    public ai_run_id: string,
    public status: "schema_invalid" | "error",
    cause: unknown,
    provider = "the",
  ) {
    const name = PROVIDER_NAME[provider] ?? provider;
    const reason = String(cause ?? "no reason given").slice(0, 300);
    super(
      status === "schema_invalid"
        ? `The ${name} model's answer did not fit the expected shape, even after one retry: ${reason}`
        : `The ${name} provider refused the call: ${reason}`,
    );
    this.name = "GenerateError";
    this.cause = cause;
  }
}

const MODEL_CALL_TIMEOUT_MS = 120_000;
/**
 * Per tier for task calls. Requirement decomposition on gpt-6-luna measured 396 s for one call
 * (19k output tokens); extraction runs detached, so a long limit stalls no tab. Reasoning calls run
 * inside a request (gpt-6-sol: decision package 27 s, plan 19 s, draft 7 s).
 */
const TIER_TIMEOUT_MS: Record<ModelTier, number> = { fast: 600_000, reasoning: 180_000 };
/** One retry on a transient provider error, not the SDK's default two: a stalled tab costs more than a lost call. */
export const MODEL_CALL_MAX_RETRIES = 1;
/**
 * D-128. Every call of one task opens with the same instructions and output schema, and Draft all
 * makes eighty of them in a row. Anthropic caches that prefix when asked (a breakpoint on the
 * instructions; the schema's tool definition sits before them in the prefix), and OpenAI caches it
 * on its own, steadier when calls share a cache key. A prefix under the provider's minimum is simply
 * not cached. Nothing about the answer changes; the read is billed at the cache price.
 */
export function cachedCall(provider: string, task_id: string, system: string) {
  if (provider === "anthropic") return { instructions: { role: "system" as const, content: system, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" as const } } } } };
  if (provider === "openai") return { instructions: system, providerOptions: { openai: { promptCacheKey: `tsi-rfx-${task_id}` } } };
  return { instructions: system };
}

export const callLimits = (timeoutMs = MODEL_CALL_TIMEOUT_MS) => ({ abortSignal: AbortSignal.timeout(timeoutMs), maxRetries: MODEL_CALL_MAX_RETRIES });

const sha256 = sha256Hex;

/** True when the parsed `taskOutput()` wrapper reports `status: "cannot_complete_safely"`. */
function reportedCannotComplete(object: unknown): boolean {
  return typeof object === "object" && object !== null && "status" in object && (object as { status: unknown }).status === "cannot_complete_safely";
}

/**
 * `AiGateway.generate` (work order item 5). Steps: resolve tier -> provider/model,
 * build the prompt, hash it, call `generateObject` with no tools on a model whose every
 * step meets the spend check first (`./checked-model`, D-182), validate (one retry on
 * schema failure), persist the `ai_runs` row and a `workflow_events` row, and return the
 * provenance envelope.
 *
 * `eval` is for Ask's eval runs alone (`lib/ask/eval/run.ts`), where an act calls the drafter: a
 * stored replay answers in the provider's place, or a live run stores the call, exactly as the
 * turn's own steps are. Either way the call meets the spend check and is recorded as any other.
 */
export async function generate<TInput, TOutput>(
  task: AiTask<TInput, TOutput>,
  input: TInput,
  opts: GenerateOptions,
  db: Db = getDb(),
  evalRun?: { standIn?: (m: { provider: AiProvider; model_id: string }) => Exclude<LanguageModel, string>; wrap?: (model: LanguageModel) => LanguageModel },
): Promise<AiRunResult<TOutput>> {
  const tiers = await getTiers(db);
  const tierConfig = tiers[task.tier];
  const provider = opts.provider ?? tierConfig.provider;
  const modelId = opts.model_id ?? tierConfig.model_id;

  const { system, user, images } = task.buildPrompt(input);
  // D-234: a picture is part of what was sent, so it is part of the hash (by its own sha256).
  const promptHash = sha256(`${system}\n\n${user}${images?.length ? `\n\n${images.map((i) => createHash("sha256").update(i.data).digest("hex")).join("\n")}` : ""}`);
  const injectionHints = detectInjectionHints(user);
  // The prompt itself, once per hash, so this run can be read back exactly as sent.
  keepPrompt(db, { prompt_hash: promptHash, task_id: task.id, task_version: task.version, system, user });

  const price = priceFor(await getPrices(db), modelId);
  // D-182: who the run is charged to, decided once so the check and the row agree.
  const charge = chargeOf(opts);
  const checked = checkedModel(
    provider,
    modelId,
    {
      rfp_id: opts.rfp_id,
      correlation_id: opts.correlation_id,
      task_id: task.id,
      task_version: task.version,
      kind: "generate",
      model_id: modelId,
      tier: task.tier,
      prompt_hash: promptHash,
      schema_version: TASK_SCHEMA_VERSION,
      ...charge,
    },
    db,
    evalRun?.standIn?.({ provider, model_id: modelId }),
  );
  const model = evalRun?.wrap ? evalRun.wrap(checked) : checked;

  let object: TOutput | undefined;
  let usage = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  let status: "ok" | "cannot_complete_safely" | "schema_invalid" | "error" = "ok";
  let errorMessage: string | undefined;
  // A retry the spend check refused: its refused row is written; the billed first attempt still is.
  let refusedRetry: SpendCeilingError | undefined;

  // A failed schema attempt was still billed; its tokens count toward cost and the ceiling.
  const addUsage = (u: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number } } | undefined) => {
    usage = {
      input: usage.input + (u?.inputTokens ?? 0),
      output: usage.output + (u?.outputTokens ?? 0),
      cache_read: usage.cache_read + (u?.inputTokenDetails?.cacheReadTokens ?? 0),
      cache_write: usage.cache_write + (u?.inputTokenDetails?.cacheWriteTokens ?? 0),
    };
  };
  const cached = cachedCall(provider, task.id, system);
  const temperature = temperatureFor(provider, modelId, task.temperature);
  const describe = (err: unknown) =>
    err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
      ? `no answer within ${TIER_TIMEOUT_MS[task.tier] / 1000} seconds`
      : err instanceof Error
        ? err.message
        : String(err);

  // D-234: with pictures the prompt is one user message, its words first and the pictures after.
  const asked = (text: string) =>
    images?.length
      ? { messages: [{ role: "user" as const, content: [{ type: "text" as const, text }, ...images.map((i) => ({ type: "image" as const, image: i.data, mediaType: i.mediaType }))] }] }
      : { prompt: text };

  const t0 = performance.now();
  try {
    const result = await generateObject({ model, schema: task.outputSchema, ...cached, ...asked(user), temperature, ...callLimits(TIER_TIMEOUT_MS[task.tier]) });
    object = result.object;
    addUsage(result.usage);
  } catch (err) {
    // The check refused before anything was sent: it wrote its own row, and nothing was billed.
    if (err instanceof SpendCeilingError) throw err;
    if (NoObjectGeneratedError.isInstance(err)) {
      addUsage(err.usage);
      const validationMessage = err.cause instanceof Error ? err.cause.message : String(err.cause ?? err.message);
      try {
        const retryUser = `${user}\n\nYour previous response failed schema validation: ${validationMessage}\nReturn valid JSON only, matching the declared schema exactly.`;
        const result = await generateObject({ model, schema: task.outputSchema, ...cached, ...asked(retryUser), temperature, ...callLimits(TIER_TIMEOUT_MS[task.tier]) });
        object = result.object;
        addUsage(result.usage);
      } catch (err2) {
        if (NoObjectGeneratedError.isInstance(err2)) addUsage(err2.usage);
        if (err2 instanceof SpendCeilingError) refusedRetry = err2;
        status = NoObjectGeneratedError.isInstance(err2) || refusedRetry ? "schema_invalid" : "error";
        errorMessage = refusedRetry ? `${validationMessage} (the retry was refused: ${refusedRetry.message})` : describe(err2);
      }
    } else {
      status = "error";
      errorMessage = describe(err);
    }
  }
  const latencyMs = Math.round(performance.now() - t0);

  if (status === "ok" && reportedCannotComplete(object)) status = "cannot_complete_safely";

  const billed = usage.input + usage.output > 0;
  const costUsd = status === "error" && !billed ? null : actualCostUsd(usage.input, usage.output, price, { read: usage.cache_read, write: usage.cache_write });
  const ai_run_id = randomUUID();

  await db.insert(ai_runs).values({
    ai_run_id,
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    task_id: task.id,
    task_version: task.version,
    kind: "generate",
    provider,
    model_id: modelId,
    tier: task.tier,
    judge_adapter: null,
    prompt_hash: promptHash,
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null,
    source_reference_ids: opts.source_reference_ids ?? [],
    input_tokens: usage.input,
    output_tokens: usage.output,
    cost_usd: costUsd,
    latency_ms: latencyMs,
    status,
    // D-128: what the prompt cache saved, beside the output (no column: it is telemetry, not a record).
    output: { result: object ?? null, injection_hints: injectionHints, ...(usage.cache_read || usage.cache_write ? { cache: { read: usage.cache_read, write: usage.cache_write } } : {}) },
    error: errorMessage ?? null,
    spend_owner: charge.spend_owner,
    via: charge.via,
  });

  recordEvent(db, {
    correlation_id: opts.correlation_id,
    rfp_id: opts.rfp_id,
    event_type: "ai_run.completed",
    actor_type: "system",
    actor_id: "ai-gateway",
    related_object_type: "ai_run",
    related_object_id: ai_run_id,
    metadata: { task_id: task.id, status },
  });

  if (refusedRetry) throw refusedRetry;
  if (status === "schema_invalid" || status === "error") {
    throw new GenerateError(ai_run_id, status, errorMessage, provider);
  }

  const provenance: ProvenanceEnvelope = {
    task_id: task.id,
    task_version: task.version,
    provider,
    model_id: modelId,
    prompt_hash: promptHash,
    schema_version: TASK_SCHEMA_VERSION,
    retrieval_snapshot_id: opts.retrieval_snapshot_id ?? null,
    source_reference_ids: opts.source_reference_ids ?? [],
    generated_at: new Date().toISOString(),
    human_confirmed: false,
  };

  return {
    ai_run_id,
    output: object as TOutput,
    provenance,
    usage: { input_tokens: usage.input, output_tokens: usage.output, cost_usd: costUsd, latency_ms: latencyMs },
  };
}
