import type { Db } from "@/lib/domain/db";
import { coverageSummary } from "@/lib/library/coverage";
import { triage_decision_packages } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { triageDecisionPackageGeneratorTask, type TriageDecisionPackageInput } from "@/lib/ai-gateway/tasks/triage-decision-package-generator";
import {
  capacitySnapshot,
  decisionInputs,
  emit,
  clientTextSegments,
  fieldsSummary,
  nextPackageVersion,
  packageCompletenessSummary,
  requireState,
  requirementsAndGatesSummary,
  transition,
  type DecisionInputs,
  type DecisionPackageRow,
} from "./context";
import { DIMENSIONS, type DimensionName } from "./rank";
import { trackRecord, trackRecordSummary } from "@/lib/outcomes/outcomes";
import { actorName } from "@/lib/shell/people";
import { packageNotes, teamNotes } from "./team-notes";

/**
 * WO-decide item 1. AI-TASK-006 writes the decision package; one `judge` call
 * scores the same state on three dimensions so the weight sliders can re-rank
 * it later without another model call (plan §5d).
 *
 * The package is analysis, not a decision. Nothing here sets `decision_state`
 * and nothing here closes an RFP — `decision.ts` does that, and only with a
 * person's name on it (AGENTS.md rule 12, BR-002).
 */

export const ACTOR_ID = "decide.generateDecisionPackage";

/** Runs from analysis; re-runs from the decision states and bump the version. */
const RUNNABLE_STATES = ["analysis_in_progress", "decision_package_ready", "decision_pending", "work_started_decision_pending"] as const;

const SCALE_LABELS = ["disqualifying", "serious doubt", "mixed", "solid", "strong"];

/** One score question per dimension, on the state the model just saw. */
function dimensionQuestions(): JudgeQuestion[] {
  const scale = { min: 1, max: 5, labels: SCALE_LABELS };
  return [
    {
      kind: "score",
      id: "eligibility",
      question: "How well does TSI meet this solicitation's mandatory eligibility requirements and gates, on the evidence given?",
      scale,
    },
    {
      kind: "score",
      id: "attractiveness",
      question: "How attractive is this opportunity for TSI in value, strategic fit and win prospects, on the evidence given?",
      scale,
    },
    {
      kind: "score",
      id: "delivery_feasibility",
      question: "How feasible is producing a complete, compliant response by the submission deadline with the time and information available?",
      scale,
    },
  ];
}

/** The judge sees the same facts the model saw, and nothing else. */
function judgeState(inputs: DecisionInputs): Record<string, unknown> {
  return {
    rfp_name: inputs.rfp.rfp_name,
    issuer: inputs.rfp.issuer_name,
    line_of_business: inputs.rfp.line_of_business,
    submission_deadline: inputs.rfp.submission_deadline,
    days_remaining: inputs.days_remaining,
    package_completeness_state: inputs.rfp.package_completeness_state,
    estimated_annual_value_usd: inputs.rfp.estimated_annual_value_usd,
    strategic_value: inputs.rfp.strategic_value,
    complexity_candidate: inputs.rfp.complexity_candidate,
    requirement_total: inputs.counts.total,
    requirements_by_mandatory_level: inputs.counts.by_mandatory_level,
    requirements_by_category: inputs.counts.by_category,
    gates: inputs.gates.map((g) => ({
      category: g.gate_category,
      system_classification: g.system_classification,
      final_disposition: g.final_disposition,
      requirement: g.requirement_text.slice(0, 300),
    })),
    extracted_fields: inputs.fields.map((f) => ({ name: f.field_name, value: f.value, status: f.status })),
  };
}

export interface GenerateDecisionPackageResult {
  status: "ok" | "skipped";
  reason?: string;
  decision_package: DecisionPackageRow | null;
  /** Null when the judge was unavailable. The package still stands. */
  judge_adapter: string | null;
  judge_blocked_reason: string | null;
  dimension_scores: Partial<Record<DimensionName, number>>;
  cost_usd: number;
}

export async function generateDecisionPackage(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
): Promise<GenerateDecisionPackageResult> {
  const inputs = decisionInputs(db, rfp_id);
  requireState(inputs.rfp, RUNNABLE_STATES, "A decision package");
  if (!inputs.ready) {
    return {
      status: "skipped",
      reason: inputs.not_ready_reason ?? "Nothing to decide on.",
      decision_package: null,
      judge_adapter: null,
      judge_blocked_reason: null,
      dimension_scores: {},
      cost_usd: 0,
    };
  }

  // D-194: what the team said, weighed as their judgment; the words go fenced like the RFP's own.
  const notes = packageNotes(teamNotes(db, rfp_id), (id) => actorName(id));
  const taskInput: TriageDecisionPackageInput = {
    package_completeness_summary: packageCompletenessSummary(inputs),
    extracted_fields_summary: fieldsSummary(inputs),
    // D-069: what the library already answers, when the read has run.
    requirements_and_gates_summary: [requirementsAndGatesSummary(inputs), coverageSummary(db, rfp_id)].filter(Boolean).join("\n\n"),
    owner_input: notes.owner_input,
    capacity_snapshot: capacitySnapshot(inputs),
    track_record: trackRecordSummary(trackRecord(db, rfp_id), inputs.rfp.line_of_business),
    decision_model_configuration: decisionModelConfiguration(),
    client_text: [...clientTextSegments(inputs), ...notes.segments],
  };

  const run = await gateway.generate(triageDecisionPackageGeneratorTask, taskInput, {
    rfp_id,
    correlation_id,
    source_reference_ids: inputs.source_reference_ids,
  });
  const out = run.output;
  if (out.status !== "ok" || !out.result) {
    return {
      status: "skipped",
      reason: out.failure ? `${out.failure.reason_code}: ${out.failure.summary}` : "The model returned no package.",
      decision_package: null,
      judge_adapter: null,
      judge_blocked_reason: null,
      dimension_scores: {},
      cost_usd: run.usage.cost_usd ?? 0,
    };
  }
  const result = out.result;

  // The judge is a second opinion on the same state. It degrades to no scores
  // rather than blocking the package — the same shape retrieve's rerank uses.
  let dimension_scores: Partial<Record<DimensionName, number>> = {};
  let judge_adapter: string | null = null;
  let judge_blocked_reason: string | null = null;
  let judge_cost = 0;
  try {
    const judged = await gateway.judge(judgeState(inputs), dimensionQuestions(), { rfp_id, correlation_id, feature: "bid_scores" });
    judge_adapter = judged.adapter;
    judge_cost = judged.usage.cost_usd ?? 0;
    for (const answer of judged.answers) {
      if (answer.kind !== "score") continue;
      if (!DIMENSIONS.includes(answer.id as DimensionName)) continue;
      dimension_scores[answer.id as DimensionName] = answer.score;
    }
  } catch (err) {
    judge_blocked_reason = (err as Error).message;
    dimension_scores = {};
  }

  const version = nextPackageVersion(db, rfp_id);
  const decision_due_at = new Date(Date.now() + policy.decision.decision_sla_hours.value * 3_600_000).toISOString();
  const source_reference_ids = run.provenance.source_reference_ids;

  const row = db
    .insert(triage_decision_packages)
    .values({
      rfp_id,
      version,
      package_completeness_summary: result.package_completeness_summary,
      executive_summary: result.executive_summary,
      gate_summary: result.gate_summary,
      attractiveness_summary: result.attractiveness_summary,
      delivery_feasibility_summary: result.delivery_feasibility_summary,
      risk_summary: result.risk_summary,
      missing_information: result.missing_information,
      recommended_decision: result.recommended_decision,
      recommended_support_tier: result.recommended_support_tier,
      recommendation_confidence: result.recommendation_confidence,
      dimension_scores: dimension_scores as Record<string, number>,
      material_assumptions: result.material_assumptions,
      required_decision_owner_id: inputs.rfp.opportunity_owner_id ?? "unassigned",
      decision_due_at,
      source_reference_ids,
      ai_run_id: run.ai_run_id,
    })
    .returning()
    .get();

  emit(db, {
    rfp_id,
    correlation_id,
    event_type: "decision_package.generated",
    actor_id: ACTOR_ID,
    reason: `Version ${version}. Recommends ${result.recommended_decision.replace(/_/g, " ")}.`,
    related_object_type: "triage_decision_package",
    related_object_id: row.decision_package_id,
    metadata: {
      version,
      recommended_decision: result.recommended_decision,
      recommended_support_tier: result.recommended_support_tier,
      dimension_scores,
      judge_adapter,
      judge_blocked_reason,
      ai_run_id: run.ai_run_id,
      decision_due_at,
    },
  });

  // analysis -> package ready -> pending a person's decision. Two moves, both
  // recorded, because the board shows "ready" and "pending" differently.
  if (inputs.rfp.lifecycle_state === "analysis_in_progress") {
    transition(db, {
      move: "decision_package",
      rfp_id,
      from: "analysis_in_progress",
      to: "decision_package_ready",
      correlation_id,
      actor_id: ACTOR_ID,
      reason: `Decision package version ${version} generated.`,
      metadata: { decision_package_id: row.decision_package_id },
    });
    transition(db, {
      move: "decision_ready",
      rfp_id,
      from: "decision_package_ready",
      to: "decision_pending",
      correlation_id,
      actor_id: ACTOR_ID,
      reason: `Waiting on a pursue decision from ${row.required_decision_owner_id}.`,
      metadata: { decision_due_at },
      patch: {
        decision_state: "owner_review_needed",
        next_action: "Record the pursue decision",
        next_action_due_at: decision_due_at,
      },
    });
  }

  return {
    status: "ok",
    decision_package: row,
    judge_adapter,
    judge_blocked_reason,
    dimension_scores,
    cost_usd: (run.usage.cost_usd ?? 0) + judge_cost,
  };
}

/** What the prompt is told about the decision model. Every number is unapproved. */
function decisionModelConfiguration(): string {
  const w = policy.decision.dimension_weights.value;
  return [
    "Decision model: multiple dimensions, never one score (vault 03_Workflow/decision_model.yaml).",
    "Dimensions: eligibility, attractiveness, delivery feasibility, risk. Report each separately.",
    `Re-rank weights, all pending approval by ${policy.decision.dimension_weights.approver}: eligibility ${w.eligibility}, attractiveness ${w.attractiveness}, delivery feasibility ${w.delivery_feasibility}.`,
    `Decision SLA: ${policy.decision.decision_sla_hours.value} hours (pending approval).`,
    "A failed gate alone never produces a no-bid (BR-004). Recommend, and say what a person must decide.",
  ].join("\n");
}
