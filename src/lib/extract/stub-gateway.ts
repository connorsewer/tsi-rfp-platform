import type { AiGateway, AiRunResult, AiTask, AiTaskId, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { MetadataExtractorInput } from "@/lib/ai-gateway/tasks/metadata-extractor";
import type { RequirementDecomposerInput } from "@/lib/ai-gateway/tasks/requirement-decomposer";
import type { GateAssessorInput } from "@/lib/ai-gateway/tasks/gate-assessor";
import type { RequiredFormsReaderInput } from "@/lib/ai-gateway/tasks/required-forms-reader";

/**
 * Deterministic stand-in for AI-TASK-003/004/005. Tests script exact outputs;
 * the self-check falls back to the derived defaults below when no provider has
 * credit. Every output still goes through the task's Zod schema in the real
 * gateway, so shapes here match the contract exactly.
 */

export interface StubScript {
  /** Output per task, either fixed or derived from the input. */
  outputs?: Partial<Record<AiTaskId, unknown | ((input: unknown) => unknown)>>;
  cost_usd?: number;
  /** The field check's judge (D-031). Without it the judge throws and the extractor's numbers stand. */
  judge?: AiGateway["judge"];
}

export interface StubGateway extends AiGateway {
  /** Inputs the module passed, in call order. Lets a test assert fencing and windowing. */
  calls: Array<{ task_id: AiTaskId; input: unknown; prompt: { system: string; user: string } }>;
}

export function createExtractStubGateway(script: StubScript = {}): StubGateway {
  const calls: StubGateway["calls"] = [];
  return {
    calls,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      calls.push({ task_id: task.id, input, prompt: task.buildPrompt(input) });
      const scripted = script.outputs?.[task.id];
      const output = (typeof scripted === "function" ? (scripted as (i: unknown) => unknown)(input) : (scripted ?? defaultOutput(task.id, input))) as TOutput;
      return {
        ai_run_id: `stub-${task.id}-${calls.length}`,
        output,
        provenance: {
          task_id: task.id,
          task_version: task.version,
          provider: opts.provider ?? "anthropic",
          model_id: "stub-deterministic",
          prompt_hash: "stub",
          schema_version: "1.0.0",
          retrieval_snapshot_id: null,
          source_reference_ids: opts.source_reference_ids ?? [],
          generated_at: new Date().toISOString(),
          human_confirmed: false,
        },
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: script.cost_usd ?? 0, latency_ms: 0 },
      };
    },
    async judge(state, questions, opts): Promise<JudgeResult> {
      if (script.judge) return script.judge(state, questions, opts);
      throw new Error("extract stub gateway: no judge scripted");
    },
  };
}

function defaultOutput(task_id: AiTaskId, input: unknown): unknown {
  if (task_id === "AI-TASK-003") return stubMetadata(input as MetadataExtractorInput);
  if (task_id === "AI-TASK-004") return stubRequirements(input as RequirementDecomposerInput);
  if (task_id === "AI-TASK-005") return stubGates(input as GateAssessorInput);
  if (task_id === "AI-TASK-033") return stubFormsSort(input as RequiredFormsReaderInput);
  throw new Error(`extract stub gateway: no stub for ${task_id}`);
}

const LOCATOR = /^\[([^\]]+)\]\s?/;

/** First locator in a segment, so stub citations resolve like real ones. */
function firstLocator(text: string): { locator_type: "page" | "row" | "paragraph"; locator_value: string } {
  const line = text.split("\n").find((l) => LOCATOR.test(l)) ?? "";
  const value = LOCATOR.exec(line)?.[1] ?? "whole document";
  const locator_type = value.startsWith("page") ? "page" : /row\s*\d+/i.test(value) ? "row" : "paragraph";
  return { locator_type, locator_value: value };
}

function stubMetadata(input: MetadataExtractorInput) {
  const doc = input.documents[0];
  const loc = firstLocator(doc?.text ?? "");
  const cite = (evidence: string) => ({
    source_object_type: "package_item" as const,
    source_object_id: doc?.source_object_id ?? "unknown",
    ...loc,
    evidence_text: evidence.slice(0, 600),
  });
  const number = /\b(RFP[- ]?[\dA-Z-]{3,}|\d{2}-\d{2})\b/i.exec(doc?.text ?? "")?.[0] ?? null;
  return {
    status: "ok" as const,
    failure: null,
    result: {
      fields: [
        {
          field_name: "solicitation_number",
          extracted_value: number,
          normalized_value: number,
          confidence: number ? 0.85 : 0.2,
          status: number ? ("found" as const) : ("missing" as const),
          citations: number ? [cite(number)] : [],
          notes: "Stub gateway: matched a solicitation-number pattern.",
        },
        {
          field_name: "submission_deadline",
          extracted_value: null,
          normalized_value: null,
          confidence: 0.3,
          status: "ambiguous" as const,
          citations: [cite("stub: no deadline parsed")],
          notes: "Stub gateway does not parse dates. A person confirms the deadline.",
        },
      ],
    },
  };
}

function stubRequirements(input: RequirementDecomposerInput) {
  const doc = input.documents[0];
  const lines = (doc?.text ?? "").split("\n").filter((l) => LOCATOR.test(l));
  const requirements = lines.slice(0, 40).map((line, i) => {
    const locator_value = LOCATOR.exec(line)![1];
    const text = line.replace(LOCATOR, "").slice(0, 400) || `Requirement at ${locator_value}`;
    return {
      temp_id: `R-${i + 1}`,
      parent_temp_id: null,
      requirement_text: text,
      normalized_requirement: text.toLowerCase(),
      category: i % 5 === 0 ? "security" : "experience",
      kind: "question" as const,
      mandatory_level: i % 3 === 0 ? ("mandatory" as const) : ("scored" as const),
      response_type: "narrative" as const,
      character_limit: null,
      page_limit: null,
      evaluation_weight: null,
      source_label: locator_value,
      citations: [
        {
          source_object_type: "package_item" as const,
          source_object_id: doc?.source_object_id ?? "unknown",
          locator_type: locator_value.startsWith("page") ? ("page" as const) : /row\s*\d+/i.test(locator_value) ? ("row" as const) : ("paragraph" as const),
          locator_value,
          evidence_text: text.slice(0, 600),
        },
      ],
    };
  });
  return { status: "ok" as const, failure: null, result: { requirements, required_artifacts: [] } };
}

function stubGates(input: GateAssessorInput) {
  return {
    status: "ok" as const,
    failure: null,
    result: {
      gates: input.requirements.map((r) => ({
        requirement_id: r.source_object_id,
        gate_category: /^\[([a-z_]+)\]/i.exec(r.text)?.[1] ?? "security",
        system_classification: "unresolved" as const,
        system_rationale: "Stub gateway: no TSI facts supplied, so the gate stays unresolved for a person.",
        confidence: 0.6,
        citations: [],
      })),
    },
  };
}

/** D-150: every form a form due with the bid, none the same as another. Tests script the rest. */
function stubFormsSort(input: RequiredFormsReaderInput) {
  return {
    status: "ok" as const,
    failure: null,
    result: { forms: input.forms.map((f) => ({ id: f.id, kind: "form" as const, timing: "with_bid" as const, condition: null, same_as: null })) },
  };
}
