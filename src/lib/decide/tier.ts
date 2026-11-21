import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { span } from "@/lib/rfp/lifecycle";
import type { Db } from "@/lib/domain/db";
import { ai_runs, rfp_opportunities, support_tier_assignments } from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { policy } from "@/config/policy";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { supportTierRecommenderTask, type SupportTierRecommenderInput } from "@/lib/ai-gateway/tasks/support-tier-recommender";
import { SupportTierRecommendationSchema } from "@/lib/ai-gateway/task-schemas";
import { decisionInputs, emit, latestPackage, loadRfp, requireState, transition } from "./context";
import { reasonOrNone } from "@/lib/domain/reasons";

/**
 * WO-decide item 5. The support tier is a separate question from the pursue
 * decision (vault support_tiers.yaml: "tier is separate from pursue decision").
 * AI-TASK-007 recommends; a person assigns. The recommendation alone writes no
 * `support_tier_assignments` row — the row is the human act.
 */

export type SupportTier = (typeof E.SUPPORT_TIER)[number];
export type TierAssignmentRow = typeof support_tier_assignments.$inferSelect;

/**
 * Service packages from vault 03_Workflow/support_tiers.yaml v1.0.0,
 * `approval_status: proposed`. Read as deliverables, not promises: the page
 * shows them under the same pending-approval mark the thresholds carry.
 */
const SERVICE_PACKAGE_VERSION = "proposed-1.1.0";
export const TIER_DELIVERABLES: Record<SupportTier, string[]> = {
  white_glove: [
    "Live kick-off call with Nikki's team",
    "Dedicated RFP lead",
    "Custom strategy",
    "Custom research where justified",
    "Custom design where justified",
    "Full project plan",
    "Compliance matrix (by complexity, or when the RFP requires one)",
    "Planned domain reviews",
    "Trigger-based executive review",
    "Debrief (required unless waived)",
  ],
  standard: [
    "Kick-off on the plan; a call when the lead asks for one",
    "Assigned RFP lead",
    "Standard strategy",
    "Targeted research",
    "Standard design templates",
    "Standard project plan",
    "Compliance matrix on recommendation",
    "Gap and controlled-domain reviews",
    "Executive review by exception only",
    "Trigger-based debrief",
  ],
  automated: [
    "Kick-off on the plan, answered without a call",
    "RFP lead oversight only",
    "Structured strategy inputs",
    "Minimal research",
    "Standard template design",
    "Lightweight project plan",
    "Compliance matrix only if required",
    "Domain reviews by exception only",
    "No executive review unless an exception",
    "Debrief on manual or exception trigger",
  ],
};

export type TierRecommendation = ReturnType<typeof parseRecommendation>;

function parseRecommendation(output: unknown) {
  const parsed = SupportTierRecommendationSchema.safeParse(output);
  return parsed.success ? parsed.data : null;
}

export interface RecommendTierResult {
  status: "ok" | "skipped";
  reason?: string;
  recommendation: NonNullable<TierRecommendation> | null;
  ai_run_id: string | null;
  cost_usd: number;
}

/**
 * D-220. Where a person may record or change the tier: from the pursue decision until the package
 * goes out. A suggestion runs from the same states, and a re-run from later states changes no state.
 */
// Kick-off pending is left out, as it always was: the plan moves through it in one approval (plan.ts, D-066).
export const TIER_STATES = [...span("pursue_approved", "tier_assigned"), ...span("planning", "submission_ready")];
const RECOMMENDABLE_STATES = TIER_STATES;

export async function recommendTier(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<RecommendTierResult> {
  const inputs = decisionInputs(db, rfp_id);
  requireState(inputs.rfp, RECOMMENDABLE_STATES, "A tier recommendation");
  const pkg = latestPackage(db, rfp_id);

  const taskInput: SupportTierRecommenderInput = {
    pursuit_context: `Bid decision recorded. ${pkg ? `The decision package recommended ${pkg.recommended_support_tier.replace(/_/g, " ")}.` : "No decision package is saved."}`,
    value_and_strategic_context: [
      inputs.rfp.estimated_annual_value_usd === null
        ? "Estimated annual value: not in the package yet."
        : `Estimated annual value: ${inputs.rfp.estimated_annual_value_usd} USD (source: ${inputs.rfp.value_source ?? "unknown"}).`,
      `Strategic value: ${inputs.rfp.strategic_value}. Account type: ${inputs.rfp.account_type}. Line of business: ${inputs.rfp.line_of_business}.`,
    ].join(" "),
    complexity: `Complexity candidate: ${inputs.rfp.complexity_candidate}. ${inputs.counts.total} requirements across ${Object.keys(inputs.counts.by_category).length} categories; ${inputs.gates.length} gates, ${inputs.gates.filter((g) => g.final_disposition === "unresolved").length} unresolved.`,
    deadline_days_remaining: inputs.days_remaining,
    deadline_words: inputs.deadline_words,
    capacity_snapshot: "No capacity system is connected, so treat team capacity as unknown and say what you assumed.",
    tier_policy_summary: tierPolicySummary(),
  };

  const run = await gateway.generate(supportTierRecommenderTask, taskInput, { rfp_id, correlation_id });
  const out = run.output;
  if (out.status !== "ok" || !out.result) {
    return {
      status: "skipped",
      reason: out.failure ? `${out.failure.reason_code}: ${out.failure.summary}` : "The model returned no recommendation.",
      recommendation: null,
      ai_run_id: run.ai_run_id,
      cost_usd: run.usage.cost_usd ?? 0,
    };
  }
  return { status: "ok", recommendation: out.result, ai_run_id: run.ai_run_id, cost_usd: run.usage.cost_usd ?? 0 };
}

/**
 * The most recent AI-TASK-007 recommendation for the RFP, read back out of its
 * `ai_runs` row. No second table and no extra event type: the provenance row
 * the gateway already wrote is the record (AGENTS.md rule 4).
 */
export function latestTierRecommendation(db: Db, rfp_id: string): { recommendation: NonNullable<TierRecommendation>; ai_run_id: string } | null {
  const runs = db
    .select()
    .from(ai_runs)
    .where(and(eq(ai_runs.rfp_id, rfp_id), eq(ai_runs.task_id, "AI-TASK-007")))
    .orderBy(desc(ai_runs.generated_at))
    .all();
  for (const run of runs) {
    // ai_runs.output = { result: <task output wrapper>, injection_hints }; the recommendation is one level down.
    const output = run.output as { result?: { status?: string; result?: unknown } } | null;
    const parsed = parseRecommendation(output?.result?.result);
    if (parsed) return { recommendation: parsed, ai_run_id: run.ai_run_id };
  }
  return null;
}

export interface AssignTierInput {
  rfp_id: string;
  assigned_tier: SupportTier;
  /** A person. Tier assignment and tier override are both on the always-human list. */
  assigned_by: string;
  /** Required when the assigned tier differs from the recommendation. */
  override_reason?: string | null;
  /** Defaults to the latest AI-TASK-007 recommendation, then the package's tier, then the tier assigned (D-220). */
  recommended_tier?: SupportTier;
  recommendation_rationale?: string | null;
  capacity_impact?: string;
  correlation_id?: string;
}

export interface AssignTierResult {
  assignment: TierAssignmentRow;
  override_flag: boolean;
  previous_state: E.RfpLifecycleState;
  new_state: E.RfpLifecycleState;
}

export function assignTier(db: Db, input: AssignTierInput): AssignTierResult {
  if (!E.SUPPORT_TIER.includes(input.assigned_tier)) throw new Error("Choose a support tier.");
  const assigned_by = input.assigned_by?.trim();
  if (!assigned_by) throw new Error("A tier assignment needs the person making it.");

  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, TIER_STATES, "A tier assignment");

  const fromModel = latestTierRecommendation(db, input.rfp_id);
  const pkg = latestPackage(db, input.rfp_id);
  // D-220. An RFP that came in from the CRM mid-plan may have no suggestion at all: the person's tier is then
  // the only one on record, so it overrides nothing.
  const suggested = input.recommended_tier ?? fromModel?.recommendation.recommended_tier ?? pkg?.recommended_support_tier;
  const recommended_tier = suggested ?? input.assigned_tier;

  const override_flag = input.assigned_tier !== recommended_tier;
  // D-545 (NB-4): a tier that differs from the suggestion is recorded as an override, with "No reason given." when none is written.
  const override_reason = reasonOrNone(input.override_reason);

  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  const row = db
    .insert(support_tier_assignments)
    .values({
      rfp_id: input.rfp_id,
      recommended_tier,
      recommendation_rationale: input.recommendation_rationale ?? fromModel?.recommendation.rationale ?? (suggested ? null : "No suggestion was saved; the tier is the person's."),
      assigned_tier: input.assigned_tier,
      assigned_by,
      override_flag,
      override_reason: override_flag ? override_reason : null,
      service_package_version: SERVICE_PACKAGE_VERSION,
      deliverables: TIER_DELIVERABLES[input.assigned_tier],
      capacity_impact: input.capacity_impact ?? fromModel?.recommendation.capacity_impact ?? "",
      ai_run_id: fromModel?.ai_run_id ?? null,
    })
    .returning()
    .get();

  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id,
    event_type: override_flag ? "support_tier.overridden" : "support_tier.assigned",
    actor_id: assigned_by,
    actor_type: "user",
    reason: override_flag
      ? override_reason
      : suggested
        ? `Assigned the recommended ${input.assigned_tier.replace(/_/g, " ")} tier.`
        : `Assigned the ${input.assigned_tier.replace(/_/g, " ")} tier; no suggestion was saved.`,
    related_object_type: "support_tier_assignment",
    related_object_id: row.support_tier_assignment_id,
    metadata: {
      assigned_tier: input.assigned_tier,
      recommended_tier,
      override_flag,
      service_package_version: SERVICE_PACKAGE_VERSION,
      deliverables: row.deliverables,
    },
  });

  if (rfp.lifecycle_state === "pursue_approved") {
    transition(db, {
      rfp_id: input.rfp_id,
      from: "pursue_approved",
      to: "tier_assigned",
      correlation_id,
      actor_id: assigned_by,
      actor_type: "user",
      reason: `${input.assigned_tier.replace(/_/g, " ")} tier assigned by ${assigned_by}.`,
      metadata: { support_tier_assignment_id: row.support_tier_assignment_id, override_flag },
      patch: { support_tier: input.assigned_tier, next_action: "Confirm the plan" },
    });
  } else {
    // Re-assignment from `tier_assigned` or later: a new row, the same state, the tier updated.
    db.update(rfp_opportunities)
      .set({ support_tier: input.assigned_tier, updated_at: new Date().toISOString() })
      .where(eq(rfp_opportunities.rfp_id, input.rfp_id))
      .run();
  }

  return {
    assignment: row,
    override_flag,
    previous_state: rfp.lifecycle_state,
    new_state: rfp.lifecycle_state === "pursue_approved" ? "tier_assigned" : rfp.lifecycle_state,
  };
}

/**
 * Assignments in force for the RFP, newest first. A re-assignment never rewrites the first one, and one an Undo of
 * Confirm tier and plan took back (`withdrawn_at`, D-558) is left out: its event stays in Activity. Every read of
 * the table goes through here or `currentTierAssignment` (tier-reads.test.ts).
 */
export function tierHistory(db: Db, rfp_id: string): TierAssignmentRow[] {
  return db
    .select()
    .from(support_tier_assignments)
    .where(and(eq(support_tier_assignments.rfp_id, rfp_id), isNull(support_tier_assignments.withdrawn_at)))
    .orderBy(desc(support_tier_assignments.assigned_at), sql`rowid desc`)
    .all();
}

/** D-558. The tier assignment in force: the newest one not taken back, or null. */
export function currentTierAssignment(db: Db, rfp_id: string): TierAssignmentRow | null {
  return (
    db
      .select()
      .from(support_tier_assignments)
      .where(and(eq(support_tier_assignments.rfp_id, rfp_id), isNull(support_tier_assignments.withdrawn_at)))
      .orderBy(desc(support_tier_assignments.assigned_at), sql`rowid desc`)
      .get() ?? null
  );
}

/** D-558. Undo of Confirm tier and plan takes its assignment back; the row stays as history. */
export function withdrawTierAssignment(db: Db, support_tier_assignment_id: string): void {
  db.update(support_tier_assignments).set({ withdrawn_at: new Date().toISOString() }).where(eq(support_tier_assignments.support_tier_assignment_id, support_tier_assignment_id)).run();
}

/** Thresholds as configuration, marked unapproved, exactly as the prompt must see them. */
function tierPolicySummary(): string {
  const t = policy.tiers;
  return [
    `Tier policy version ${SERVICE_PACKAGE_VERSION}, approval status proposed. Do not treat these as approved rules.`,
    `White Glove candidate above ${t.white_glove_min_annual_value_usd.value} USD estimated annual value (pending approval by ${t.white_glove_min_annual_value_usd.approver}).`,
    `Automated candidate at or below ${t.automated_max_annual_value_usd.value} USD.`,
    `Complexity that pushes a candidate up a tier: ${t.white_glove_complexity.value.join(", ")}.`,
    "Dimensions: value, strategic importance, account type, relationship strength, complexity, risk, content coverage, delivery capacity, executive direction.",
    "The tier is independent of the pursue decision. An override needs an approver and a rationale.",
  ].join("\n");
}
