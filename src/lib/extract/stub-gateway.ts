import type { AiGateway, AiRunResult, AiTask, AiTaskId, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { stubRun } from "@/lib/ai-gateway/stub-run";
import type { MetadataExtractorInput } from "@/lib/ai-gateway/tasks/metadata-extractor";
import type { RequirementDecomposerInput } from "@/lib/ai-gateway/tasks/requirement-decomposer";
import type { RequirementClassifierInput } from "@/lib/ai-gateway/tasks/requirement-classifier";
import type { QuestionCheckerInput } from "@/lib/ai-gateway/tasks/question-checker";
import type { GateAssessorInput } from "@/lib/ai-gateway/tasks/gate-assessor";
import type { RequiredFormsReaderInput } from "@/lib/ai-gateway/tasks/required-forms-reader";

/**
 * Deterministic stand-in for AI-TASK-003/004/005/033/036/037/039. Tests script exact outputs;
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
  // What the latest first read said of each passage of each file, so the stub's second read agrees with it.
  const firstRead = new Map<string, string>();
  return {
    calls,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      calls.push({ task_id: task.id, input, prompt: task.buildPrompt(input) });
      const scripted = script.outputs?.[task.id];
      const output = (typeof scripted === "function" ? (scripted as (i: unknown) => unknown)(input) : (scripted ?? defaultOutput(task.id, input, firstRead))) as TOutput;
      if (task.id === "AI-TASK-036") for (const c of (output as { result?: { passages?: Array<{ id: string; kind: string }> } | null }).result?.passages ?? []) firstRead.set(fileId(input, c.id), c.kind);
      return stubRun(task, output, opts, { ai_run_id: `stub-${task.id}-${calls.length}`, cost_usd: script.cost_usd });
    },
    async judge(state, questions, opts): Promise<JudgeResult> {
      if (script.judge) return script.judge(state, questions, opts);
      throw new Error("extract stub gateway: no judge scripted");
    },
  };
}

function defaultOutput(task_id: AiTaskId, input: unknown, firstRead: ReadonlyMap<string, string>): unknown {
  if (task_id === "AI-TASK-003") return stubMetadata(input as MetadataExtractorInput);
  if (task_id === "AI-TASK-004") return stubRequirements(input as RequirementDecomposerInput);
  if (task_id === "AI-TASK-005") return stubGates(input as GateAssessorInput);
  if (task_id === "AI-TASK-033") return stubFormsSort(input as RequiredFormsReaderInput);
  if (task_id === "AI-TASK-036") return stubClasses(input as RequirementClassifierInput);
  if (task_id === "AI-TASK-037") return stubCheck(input as QuestionCheckerInput, firstRead);
  // D-248: no instruction says where answers go, so the app's own suggestions stand. Tests script the rest.
  if (task_id === "AI-TASK-039") return { status: "ok" as const, failure: null, result: { places: [] } };
  // D-567: an outline read that finds nothing to send, so the outline stays as the rows give it. Tests script the rest.
  if (task_id === "AI-TASK-048") return { status: "ok" as const, failure: null, result: { deliverables: [] } };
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

/** One answer per passage id, filled in for a test: a question unless `kind` says otherwise. */
export function passageClass(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    kind: "question" as const,
    heading_level: null,
    parent: null,
    continues: null,
    mandatory_level: "mandatory" as const,
    response_type: "narrative" as const,
    character_limit: null,
    page_limit: null,
    evaluation_weight: null,
    category: "experience",
    ...over,
  };
}

/** The classifier's output for `passages`, for a test to script. */
export function classified(passages: Array<ReturnType<typeof passageClass>>, required_artifacts: Array<{ name: string; passages: string[] }> = []) {
  return { status: "ok" as const, failure: null, result: { passages, required_artifacts } };
}

/** Parsing step 2: a heading passage is a heading, everything else a question. */
function stubClasses(input: RequirementClassifierInput) {
  const shape = new Map<string, string>();
  for (const line of input.passages.text.split("\n")) {
    const m = /^\[(P\d+); [^;\]]+; ([a-z ]+)/.exec(line);
    if (m) shape.set(m[1], m[2]);
  }
  return classified(
    input.passage_ids.map((id, i) =>
      shape.get(id) === "heading"
        ? passageClass(id, { kind: "heading", heading_level: 1, category: "other", mandatory_level: "informational" })
        : passageClass(id, { mandatory_level: i % 3 === 0 ? "mandatory" : "scored", category: i % 5 === 0 ? "security" : "experience" }),
    ),
  );
}

/** A passage id within its file: files are read at once (D-635), and each numbers its passages from P1. */
const fileId = (input: unknown, id: string) => `${(input as { passages?: { source_object_id?: string } }).passages?.source_object_id ?? ""}:${id}`;

/** The second read agrees with the first: a heading or page furniture is boilerplate, and a passage the first read never answered is a question. */
function stubCheck(input: QuestionCheckerInput, firstRead: ReadonlyMap<string, string>) {
  const kindOf = (id: string) => {
    const k = firstRead.get(fileId(input, id)) ?? "question";
    return (k === "heading" || k === "furniture" ? "boilerplate" : k) as "question" | "instruction" | "boilerplate";
  };
  return { status: "ok" as const, failure: null, result: { passages: input.passage_ids.map((id) => ({ id, kind: kindOf(id) })) } };
}
