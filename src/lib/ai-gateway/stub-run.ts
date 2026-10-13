import type { AiRunResult, AiTask, GenerateOptions } from "./contracts";

/**
 * The run a deterministic stub gateway returns for `output`: provenance marked "stub-deterministic"
 * and zero usage apart from `cost_usd`. Shared by the ingest, extract and decide stubs.
 */
export function stubRun<TInput, TOutput>(
  task: AiTask<TInput, TOutput>,
  output: TOutput,
  opts: GenerateOptions,
  run: { ai_run_id: string; cost_usd?: number; retrieval_snapshot_id?: string | null },
): AiRunResult<TOutput> {
  return {
    ai_run_id: run.ai_run_id,
    output,
    provenance: {
      task_id: task.id,
      task_version: task.version,
      provider: opts.provider ?? "anthropic",
      model_id: "stub-deterministic",
      prompt_hash: "stub",
      schema_version: "1.0.0",
      retrieval_snapshot_id: run.retrieval_snapshot_id ?? null,
      source_reference_ids: opts.source_reference_ids ?? [],
      generated_at: new Date().toISOString(),
      human_confirmed: false,
    },
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: run.cost_usd ?? 0, latency_ms: 0 },
  };
}
