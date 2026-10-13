import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { stubRun } from "@/lib/ai-gateway/stub-run";
import type { PackageInventoryInput } from "@/lib/ai-gateway/tasks/package-inventory-analyzer";

/**
 * Deterministic stand-in for `AiGateway`, used in tests and by `selfcheck.ts`
 * when `src/lib/ai-gateway/index.ts` hasn't landed yet (the gateway module is
 * being built in parallel). Only implements what `ingest` calls: AI-TASK-002.
 */
export function createStubGateway(): AiGateway {
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id !== "AI-TASK-002") throw new Error(`stub gateway: no stub for ${task.id}`);
      const output = stubPackageInventory(input as unknown as PackageInventoryInput) as unknown as TOutput;
      return stubRun(task, output, opts, { ai_run_id: `stub-${task.id}-${Math.random().toString(36).slice(2, 10)}`, retrieval_snapshot_id: opts.retrieval_snapshot_id });
    },
    async judge(): Promise<JudgeResult> {
      throw new Error("stub gateway: judge() is not used by the ingest module");
    },
  };
}

function stubPackageInventory(input: PackageInventoryInput) {
  const items = input.files.map((item) => {
    const name = item.original_filename.toLowerCase();
    let document_type = "solicitation";
    if (name.includes("pricing")) document_type = "pricing_form";
    else if (name.includes("appendix e") || name.includes("questionnaire")) document_type = "questionnaire";
    else if (name.includes("submission")) document_type = "submission_form";
    else if (name.includes("addendum")) document_type = "addendum";
    else if (name.includes("attachment")) document_type = "attachment";
    return {
      original_filename: item.original_filename,
      normalized_display_name: item.original_filename.replace(/\.[^./]+$/, ""),
      document_type,
      version_status: "current" as const,
      required_for_response: true,
      capture_completeness: "full" as const,
      rationale: `stub classification from filename pattern (${document_type})`,
    };
  });
  return { status: "ok" as const, failure: null, result: { items, suspected_missing: [] } };
}
