import type { AiGateway, AiRunResult, AiTask, AiTaskId, GenerateOptions, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { KickoffAndProjectPlanInput } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import type { SupportTierRecommenderInput } from "@/lib/ai-gateway/tasks/support-tier-recommender";

/**
 * Deterministic stand-in for AI-TASK-006/007/008 and for `judge`, shaped like
 * `src/lib/extract/stub-gateway.ts`. Tests script exact outputs; the self-check
 * falls back to the derived defaults when no provider has credit, so the whole
 * human decision path still runs with the LLM blocked.
 */

export interface DecideStubScript {
  outputs?: Partial<Record<AiTaskId, unknown | ((input: unknown) => unknown)>>;
  /** Judge scores by question id. Anything absent scores 3. */
  scores?: Record<string, number>;
  /** Makes `judge` throw, to prove the package survives without it. */
  judgeError?: string;
  /** Makes `generate` throw for these tasks, to prove the self-check's blocked path. */
  generateError?: Partial<Record<AiTaskId, string>>;
  cost_usd?: number;
}

export interface DecideStubGateway extends AiGateway {
  calls: Array<{ task_id: AiTaskId; input: unknown; prompt: { system: string; user: string } }>;
  judgeCalls: Array<{ state: Record<string, unknown>; questions: JudgeQuestion[] }>;
}

export function createDecideStubGateway(script: DecideStubScript = {}): DecideStubGateway {
  const calls: DecideStubGateway["calls"] = [];
  const judgeCalls: DecideStubGateway["judgeCalls"] = [];
  return {
    calls,
    judgeCalls,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      calls.push({ task_id: task.id, input, prompt: task.buildPrompt(input) });
      const fail = script.generateError?.[task.id];
      if (fail) throw new Error(fail);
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
    async judge(state, questions): Promise<JudgeResult> {
      judgeCalls.push({ state, questions });
      if (script.judgeError) throw new Error(script.judgeError);
      return {
        adapter: "llm-fallback",
        calibrated: false,
        answers: questions.map((q) =>
          q.kind === "score"
            ? { kind: "score" as const, id: q.id, score: script.scores?.[q.id] ?? 3 }
            : q.kind === "choice"
              ? { kind: "choice" as const, id: q.id, choice: q.options[0], probabilities: { [q.options[0]]: 1 } }
              : { kind: "noul" as const, id: q.id, probability: 0.5 },
        ),
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: script.cost_usd ?? 0, latency_ms: 0 },
        ai_run_id: `stub-judge-${judgeCalls.length}`,
      };
    },
  };
}

function defaultOutput(task_id: AiTaskId, input: unknown): unknown {
  if (task_id === "AI-TASK-006") return stubPackage();
  if (task_id === "AI-TASK-007") return stubTier(input as SupportTierRecommenderInput);
  if (task_id === "AI-TASK-008") return stubPlan(input as KickoffAndProjectPlanInput);
  throw new Error(`decide stub gateway: no stub for ${task_id}`);
}

/**
 * A package that says out loud that it came from a stub. It recommends
 * `needs_diligence`, which is the honest recommendation when no model read the
 * documents — never `pursue`, which a demo reader might take at face value.
 */
export function stubPackage() {
  const note = "Stub gateway: no model read the package. A person reads the source documents.";
  return {
    status: "ok" as const,
    failure: null,
    result: {
      package_completeness_summary: note,
      executive_summary: `${note} The counts, gates and deadline on this page are the extraction module's, not a model's.`,
      gate_summary: { classification: "unresolved" as const, blockers: [], conditions: [] },
      attractiveness_summary: { level: "unknown" as const, positive_factors: [], concerns: [{ text: note, citations: [] }] },
      delivery_feasibility_summary: { level: "unknown" as const, factors: [{ text: note, citations: [] }], days_remaining: null },
      risk_summary: { level: "unknown" as const, risks: [{ text: note, citations: [] }] },
      missing_information: ["Every dimension: no model analysis is available."],
      recommended_decision: "needs_diligence" as const,
      recommended_support_tier: "standard" as const,
      recommendation_confidence: 0.2,
      confidence_by_dimension: { eligibility: 0.2, attractiveness: 0.2, delivery_feasibility: 0.2 },
      material_assumptions: [note],
      recommended_next_action: "Read the solicitation and decide with the gates in front of you.",
    },
  };
}

function stubTier(input: SupportTierRecommenderInput) {
  return {
    status: "ok" as const,
    failure: null,
    result: {
      recommended_tier: "standard" as const,
      rationale: "Stub gateway: standard is the middle of the three tiers and the safe default with no model analysis.",
      dimension_assessments: [
        { dimension: "value", level: "unknown", rationale: "Stub gateway: no value analysis." },
        { dimension: "complexity", level: "unknown", rationale: input.complexity.slice(0, 200) },
      ],
      deliverables: [],
      capacity_impact: "Unknown. No capacity system is connected.",
      confidence: 0.2,
    },
  };
}

/**
 * Five milestones and five tasks, back-planned from the deadline at fixed
 * offsets. Deliberately includes one date past the deadline so the clamping in
 * `plan.ts` is exercised by the self-check as well as by the tests.
 */
function stubPlan(input: KickoffAndProjectPlanInput) {
  const deadline = new Date(input.submission_deadline);
  const back = (days: number) => new Date(deadline.getTime() - days * 86_400_000).toISOString();
  return {
    status: "ok" as const,
    failure: null,
    result: {
      milestones: [
        { milestone_type: "kickoff", title: "Kick-off call", planned_at: back(21), owner_role: "rfp_lead", source_deadline: false, rationale: "Stub plan." },
        { milestone_type: "content_complete", title: "All sections drafted", planned_at: back(10), owner_role: "proposal_writer", source_deadline: false, rationale: "Stub plan." },
        { milestone_type: "domain_review", title: "Domain reviews complete", planned_at: back(6), owner_role: "sme_infosec", source_deadline: false, rationale: "Stub plan." },
        { milestone_type: "final_qa", title: "Final QA and owner acceptance", planned_at: back(2), owner_role: "rfp_lead", source_deadline: false, rationale: "Stub plan." },
        { milestone_type: "submission", title: "Submit the response", planned_at: back(0), owner_role: "rfp_lead", source_deadline: true, rationale: "The solicitation's deadline." },
      ],
      tasks: [
        { title: "Confirm the deadline and submission method", task_type: "verification", owner_role: "rfp_lead", start_at: back(21), due_at: back(20), milestone_type: "kickoff", effort_hours_low: 1, effort_hours_high: 2 },
        { title: "Draft the narrative sections", task_type: "drafting", owner_role: "proposal_writer", start_at: back(20), due_at: back(11), milestone_type: "content_complete", effort_hours_low: 12, effort_hours_high: 24 },
        { title: "Information security review", task_type: "domain_review", owner_role: "sme_infosec", start_at: back(10), due_at: back(7), milestone_type: "domain_review", effort_hours_low: 2, effort_hours_high: 4 },
        { title: "Complete the required forms", task_type: "forms", owner_role: "rfp_lead", start_at: back(8), due_at: back(3), milestone_type: "final_qa", effort_hours_low: 2, effort_hours_high: 5 },
        // Past the deadline on purpose: plan.ts pulls it back and records that it did.
        { title: "Portal entry and submission", task_type: "submission", owner_role: "rfp_lead", start_at: back(1), due_at: new Date(deadline.getTime() + 86_400_000).toISOString(), milestone_type: "submission", effort_hours_low: 2, effort_hours_high: 4 },
      ],
      assumptions: ["Stub gateway: standard business days, no holidays, no capacity constraints."],
      // AI plan 6.2: the stub drafts one theme per past bid it was given, so a test can see what the call read.
      win_themes: (input.past_bids ?? []).slice(0, 4).map((b, i) => ({ theme: `Stub theme ${i + 1}`, drawn_from: b.split(" (")[0] })),
      // D-117: the stub quotes the first few words of the buyer's text it was given.
      kickoff_drafts: stubKickoffDrafts(input.buyer_context ?? []),
    },
  };
}

function stubKickoffDrafts(context: ReadonlyArray<{ text: string }>) {
  const first = context[0]?.text.split(": ").slice(1).join(": ") ?? "";
  const phrase = first.split(/\s+/).slice(0, 4).join(" ");
  return first ? { problem: `Stub problem: ${first.slice(0, 80)}`, pain_points: "", solution: "", verbiage: phrase ? [phrase, "not in the buyer's text"] : [] } : { problem: "", pain_points: "", solution: "", verbiage: [] };
}
