import { createHash, randomUUID } from "node:crypto";
import { NoObjectGeneratedError, generateObject } from "ai";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import { ai_runs, workflow_events } from "@/lib/domain/schema";
import type { AiRunResult, AiTask, GenerateOptions, ProvenanceEnvelope } from "./contracts";
import { TASK_SCHEMA_VERSION } from "./task-schemas";
import { resolveModel } from "./providers";
import { getPrices, getTiers, priceFor } from "./settings";
import { detectInjectionHints } from "./trust-boundary";
import { ROUGH_MAX_OUTPUT_TOKENS, actualCostUsd, ensureSpendAllowed, estimateCostUsd, estimateInputTokens } from "./spend";

/** Thrown by `generate` when the model output never validated, or the provider call failed. Logged first. */
export class GenerateError extends Error {
  constructor(
    public ai_run_id: string,
    public status: "schema_invalid" | "error",
    cause: unknown,
  ) {
    super(status === "schema_invalid" ? "Model output failed schema validation after one retry" : "AI provider call failed");
    this.name = "GenerateError";
    this.cause = cause;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** True when the parsed `taskOutput()` wrapper reports `status: "cannot_complete_safely"`. */
function reportedCannotComplete(object: unknown): boolean {
  return typeof object === "object" && object !== null && "status" in object && (object as { status: unknown }).status === "cannot_complete_safely";
}

/**
 * `AiGateway.generate` (work order item 5). Steps: resolve tier -> provider/model,
 * build the prompt, hash it, check the spend ceiling, call `generateObject` with no
 * tools, validate (one retry on schema failure), persist the `ai_runs` row and a
 * `workflow_events` row, and return the provenance envelope.
 */
export async function generate<TInput, TOutput>(
  task: AiTask<TInput, TOutput>,
  input: TInput,
  opts: GenerateOptions,
  db: Db = getDb(),
): Promise<AiRunResult<TOutput>> {
  const tiers = await getTiers(db);
  const tierConfig = tiers[task.tier];
  const provider = opts.provider ?? tierConfig.provider;
  const modelId = opts.model_id ?? tierConfig.model_id;

  const { system, user } = task.buildPrompt(input);
  const promptHash = sha256(`${system}\n\n${user}`);
  const injectionHints = detectInjectionHints(user);

  const prices = await getPrices(db);
  const price = priceFor(prices, modelId);
  const estimateUsd = estimateCostUsd(estimateInputTokens(system + user), ROUGH_MAX_OUTPUT_TOKENS, price);

  await ensureSpendAllowed(
    provider,
    estimateUsd,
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
    },
    db,
  );

  const model = resolveModel(provider, modelId);

  let object: TOutput | undefined;
  let usage = { input: 0, output: 0 };
  let status: "ok" | "cannot_complete_safely" | "schema_invalid" | "error" = "ok";
  let errorMessage: string | undefined;

  const t0 = performance.now();
  try {
    const result = await generateObject({ model, schema: task.outputSchema, instructions: system, prompt: user, temperature: task.temperature });
    object = result.object;
    usage = { input: result.usage.inputTokens ?? 0, output: result.usage.outputTokens ?? 0 };
  } catch (err) {
    if (NoObjectGeneratedError.isInstance(err)) {
      const validationMessage = err.cause instanceof Error ? err.cause.message : String(err.cause ?? err.message);
      try {
        const retryUser = `${user}\n\nYour previous response failed schema validation: ${validationMessage}\nReturn valid JSON only, matching the declared schema exactly.`;
        const result = await generateObject({ model, schema: task.outputSchema, instructions: system, prompt: retryUser, temperature: task.temperature });
        object = result.object;
        usage = { input: result.usage.inputTokens ?? 0, output: result.usage.outputTokens ?? 0 };
      } catch (err2) {
        status = "schema_invalid";
        errorMessage = err2 instanceof Error ? err2.message : String(err2);
      }
    } else {
      status = "error";
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }
  const latencyMs = Math.round(performance.now() - t0);

  if (status === "ok" && reportedCannotComplete(object)) status = "cannot_complete_safely";

  const costUsd = status === "error" || status === "schema_invalid" ? null : actualCostUsd(usage.input, usage.output, price);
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
    output: { result: object ?? null, injection_hints: injectionHints },
    error: errorMessage ?? null,
  });

  await db.insert(workflow_events).values({
    correlation_id: opts.correlation_id,
    rfp_id: opts.rfp_id,
    event_type: "ai_run.completed",
    actor_type: "system",
    actor_id: "ai-gateway",
    related_object_type: "ai_run",
    related_object_id: ai_run_id,
    metadata: { task_id: task.id, status },
  });

  if (status === "schema_invalid" || status === "error") {
    throw new GenerateError(ai_run_id, status, errorMessage);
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
