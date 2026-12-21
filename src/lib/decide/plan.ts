import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { span } from "@/lib/rfp/lifecycle";
import type { Db } from "@/lib/domain/db";
import { project_milestones, tasks, workflow_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { kickoffAndProjectPlanGeneratorTask, type KickoffAndProjectPlanInput } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import { decisionInputs, emit, latestPackage, loadRfp, requireState, timeToDeadline, transition, type DecisionInputs } from "./context";
import { recordEvent } from "@/lib/domain/events";
import { assignTier, currentTierAssignment, latestTierRecommendation, recommendTier, TIER_DELIVERABLES, tierHistory, type AssignTierResult, type SupportTier } from "./tier";
import { CONFIRMED_EVENT, type ConfirmedRecord } from "./unconfirm";
import { keepWinThemes, pastBidNotes, scoringText, winThemeInputs, type WinTheme } from "./win-themes";
import { buyerContext, keepKickoffDrafts } from "./kickoff-drafts";
import { instantMs, readInstant, storedInstant } from "@/lib/time/zone";

/** WO-decide item 6. Plan dates are clamped to the deadline here, not in the prompt (plan §5b rule 3). */

export const ACTOR_ID = "decide.generatePlan";
export type MilestoneRow = typeof project_milestones.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;

export const PLANNABLE_STATES = span("pursue_approved", "drafting");

/** The submission milestone is the deadline itself and is never moved by a model. */
const SUBMISSION_MILESTONE_TYPE = "submission";

export interface GeneratePlanResult {
  status: "ok" | "skipped";
  reason?: string;
  milestones: MilestoneRow[];
  tasks: TaskRow[];
  /** Dates the model put past the deadline, pulled back. */
  clamped: number;
  submission_milestone_added: boolean;
  cost_usd: number;
  win_themes: WinTheme[];
}

/** The assigned tier, else the suggestion (AI-TASK-007, then the package's). */
function tierForPlan(db: Db, rfp_id: string): { tier: SupportTier; assigned: boolean } | null {
  const rfp = loadRfp(db, rfp_id);
  const assigned = rfp.support_tier ?? tierHistory(db, rfp_id)[0]?.assigned_tier;
  if (assigned) return { tier: assigned, assigned: true };
  const suggested = latestTierRecommendation(db, rfp_id)?.recommendation.recommended_tier ?? latestPackage(db, rfp_id)?.recommended_support_tier;
  return suggested ? { tier: suggested, assigned: false } : null;
}

/** The tier the current plan was drafted for, from its `project_plan.generated` event. */
export function planTier(db: Db, rfp_id: string): SupportTier | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "project_plan.generated")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return (ev?.metadata as { tier?: SupportTier } | undefined)?.tier ?? null;
}

export async function generatePlan(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<GeneratePlanResult> {
  const inputs = decisionInputs(db, rfp_id);
  requireState(inputs.rfp, PLANNABLE_STATES, "A project plan");
  const skipped = (reason: string, cost_usd = 0): GeneratePlanResult => ({ status: "skipped", reason, milestones: [], tasks: [], clamped: 0, submission_milestone_added: false, cost_usd, win_themes: [] });

  // The package's tier stands in only when no tier suggestion comes back.
  let cost = 0;
  if (inputs.rfp.lifecycle_state === "pursue_approved" && !inputs.rfp.support_tier && !latestTierRecommendation(db, rfp_id)) {
    cost += (await recommendTier(db, gateway, rfp_id, correlation_id)).cost_usd;
  }
  const planned = tierForPlan(db, rfp_id);
  if (!planned) return skipped("There is no support tier to plan for yet. The tier suggestion did not come back; run it again from Decision.", cost);
  const tier = planned.tier;

  const zone = inputs.rfp.submission_timezone;
  const deadline = storedInstant(inputs.rfp.submission_deadline, zone);
  if (!deadline) {
    return skipped("There is no submission deadline to plan backward from. Confirm the deadline on the extraction page first.", cost);
  }

  const themeInputs = winThemeInputs(db, rfp_id);
  const buyer = buyerContext(db, rfp_id);
  const deadlineField = inputs.fields.find((f) => f.field_name === "submission_deadline");
  const taskInput: KickoffAndProjectPlanInput = {
    submission_deadline: inputs.rfp.submission_deadline!,
    deadline_source: deadlineField
      ? `${deadlineField.status}${deadlineField.confirmed_by ? ` by ${deadlineField.confirmed_by}` : ""}; source_reference_ids: ${deadlineField.source_reference_ids.join(", ") || "none"}`
      : "from the application record (typed or confirmed on the RFP)",
    tier,
    requirements_summary: requirementsSummary(inputs),
    owner_input: null,
    domain_owner_roles: smeDomainRoles(inputs),
    working_calendar_notes: `${TIER_DELIVERABLES[tier].length} tier deliverables to cover. No working-calendar system is connected; assume standard business days and say what you assumed.`,
    past_bids: pastBidNotes(themeInputs),
    scoring: scoringText(themeInputs),
    buyer_context: buyer,
  };

  const run = await gateway.generate(kickoffAndProjectPlanGeneratorTask, taskInput, { rfp_id, correlation_id });
  const out = run.output;
  cost += run.usage.cost_usd ?? 0;
  if (out.status !== "ok" || !out.result) {
    return skipped(out.failure ? `${out.failure.reason_code}: ${out.failure.summary}` : "The model returned no plan.", cost);
  }

  const plan = out.result;
  const win_themes = keepWinThemes(plan.win_themes, themeInputs);
  const kickoff_drafts = keepKickoffDrafts(plan.kickoff_drafts, buyer);
  const deadlineMs = Date.parse(deadline);
  let clamped = 0;
  /** An unparseable date becomes the deadline. */
  const backPlanned = (iso: string): string => {
    // A time the model writes with no zone is on the RFP's clock, as the deadline is.
    const t = readInstant(iso, zone)?.getTime() ?? NaN;
    if (Number.isNaN(t) || t > deadlineMs) {
      clamped += 1;
      return deadline;
    }
    return new Date(t).toISOString();
  };

  // D-545: a plan landing after approval only fills an empty plan; people work from it by then.
  const now = loadRfp(db, rfp_id).lifecycle_state;
  const approvedNow = now !== "pursue_approved" && now !== "tier_assigned";
  if (approvedNow && db.select({ id: project_milestones.milestone_id }).from(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).get())
    return skipped("The plan is approved and has milestones, so this plan was not used. Change the milestones on Plan & assign.", cost);
  // A re-plan replaces generated tasks; tasks a person added stay.
  db.delete(tasks).where(and(eq(tasks.rfp_id, rfp_id), isNotNull(tasks.ai_run_id))).run();
  const generated = db.select({ id: project_milestones.milestone_id }).from(project_milestones).where(and(eq(project_milestones.rfp_id, rfp_id), isNotNull(project_milestones.ai_run_id))).all().map((m) => m.id);
  if (generated.length) db.update(tasks).set({ milestone_id: null }).where(and(eq(tasks.rfp_id, rfp_id), isNull(tasks.ai_run_id), inArray(tasks.milestone_id, generated))).run();
  db.delete(project_milestones).where(and(eq(project_milestones.rfp_id, rfp_id), isNotNull(project_milestones.ai_run_id))).run();

  const milestoneRows: MilestoneRow[] = [];
  const idByType = new Map<string, string>();
  for (const m of plan.milestones) {
    const isSubmission = m.milestone_type === SUBMISSION_MILESTONE_TYPE || m.source_deadline;
    const row = db
      .insert(project_milestones)
      .values({
        rfp_id,
        milestone_type: m.milestone_type,
        title: m.title,
        planned_at: isSubmission ? deadline : backPlanned(m.planned_at),
        owner_role: m.owner_role,
        source_deadline: isSubmission,
        ai_run_id: run.ai_run_id,
      })
      .returning()
      .get();
    milestoneRows.push(row);
    if (!idByType.has(m.milestone_type)) idByType.set(m.milestone_type, row.milestone_id);
  }

  let submission_milestone_added = false;
  if (!milestoneRows.some((m) => m.source_deadline)) {
    const row = db
      .insert(project_milestones)
      .values({
        rfp_id,
        milestone_type: SUBMISSION_MILESTONE_TYPE,
        title: "Submit the response",
        planned_at: deadline,
        owner_role: "rfp_lead",
        source_deadline: true,
        ai_run_id: run.ai_run_id,
      })
      .returning()
      .get();
    milestoneRows.push(row);
    idByType.set(SUBMISSION_MILESTONE_TYPE, row.milestone_id);
    submission_milestone_added = true;
  }

  const taskRows: TaskRow[] = [];
  for (const t of plan.tasks) {
    const due_at = backPlanned(t.due_at);
    const startMs = readInstant(t.start_at, zone)?.getTime() ?? NaN;
    const start_at = Number.isNaN(startMs) || startMs > instantMs(due_at) ? due_at : new Date(startMs).toISOString();
    taskRows.push(
      db
        .insert(tasks)
        .values({
          rfp_id,
          milestone_id: t.milestone_type ? idByType.get(t.milestone_type) ?? null : null,
          task_type: t.task_type,
          title: t.title,
          owner_role: t.owner_role,
          start_at,
          due_at,
          effort_hours_low: t.effort_hours_low,
          effort_hours_high: t.effort_hours_high,
          ai_run_id: run.ai_run_id,
        })
        .returning()
        .get(),
    );
  }

  emit(db, {
    rfp_id,
    correlation_id,
    event_type: "project_plan.generated",
    actor_id: ACTOR_ID,
    reason: `${milestoneRows.length} milestones and ${taskRows.length} tasks, back-planned from ${deadline}.`,
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: {
      milestones: milestoneRows.length,
      tasks: taskRows.length,
      deadline,
      tier,
      tier_assigned: planned.assigned,
      clamped_dates: clamped,
      submission_milestone_added,
      assumptions: plan.assumptions,
      ai_run_id: run.ai_run_id,
      win_themes,
      win_theme_basis: { bids: themeInputs.bids.length, scoring: themeInputs.weights.length + themeInputs.criteria.length },
      // D-117: suggestions until a person saves them.
      kickoff_drafts,
    },
  });

  return {
    status: "ok",
    milestones: milestoneRows,
    tasks: taskRows,
    clamped,
    submission_milestone_added,
    cost_usd: cost,
    win_themes,
  };
}

export interface ApprovePlanInput {
  rfp_id: string;
  approved_by: string;
  kickoff_waiver_reason?: string;
  correlation_id?: string;
}

export interface ApprovePlanResult {
  states: E.RfpLifecycleState[];
  kickoff_waived: boolean;
}

export const NO_WAIVER_REASON = "Approved without a kick-off. No reason given.";

/** D-066: kick-off answers on the record mean it was held; without them `kickoff.waived` records the reason. */
export function approvePlan(db: Db, input: ApprovePlanInput): ApprovePlanResult {
  const approved_by = input.approved_by?.trim();
  if (!approved_by) throw new Error("Plan approval needs the person approving it.");

  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, ["tier_assigned"], "Plan approval");

  // D-545: a plan with no milestones yet is approved as it stands.
  const milestones = db.select().from(project_milestones).where(eq(project_milestones.rfp_id, input.rfp_id)).all();

  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  const actor = { actor_id: approved_by, actor_type: "user" as const };
  const held = db
    .select({ n: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "kickoff.answers_recorded")))
    .get();
  const waiver = held ? null : input.kickoff_waiver_reason?.trim() || NO_WAIVER_REASON;

  transition(db, {
    rfp_id: input.rfp_id,
    from: "tier_assigned",
    to: "kickoff_pending",
    correlation_id,
    ...actor,
    reason: milestones.length ? `${approved_by} approved the project plan.` : `${approved_by} approved the plan with no milestones drafted yet.`,
    metadata: { milestones: milestones.length, ...(milestones.length ? {} : { no_plan: true }) },
  });
  if (waiver) {
    emit(db, {
      rfp_id: input.rfp_id,
      correlation_id,
      event_type: "kickoff.waived",
      ...actor,
      reason: waiver,
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      metadata: { waived_by: approved_by },
    });
  }
  transition(db, {
    rfp_id: input.rfp_id,
    from: "kickoff_pending",
    to: "planning",
    correlation_id,
    ...actor,
    reason: waiver ? `Kick-off waived: ${waiver}` : "Kick-off held; the answers are on the record.",
    metadata: waiver ? { kickoff_waived: true, kickoff_waiver_reason: waiver, waived_by: approved_by } : { kickoff_waived: false },
  });
  transition(db, {
    rfp_id: input.rfp_id,
    from: "planning",
    to: "drafting",
    correlation_id,
    ...actor,
    reason: "Plan approved; drafting can start.",
    metadata: {},
  });

  return { states: [...span("kickoff_pending", "drafting")], kickoff_waived: !!waiver };
}

export interface ConfirmTierAndPlanInput {
  rfp_id: string;
  tier: SupportTier;
  confirmed_by: string;
  /** Required for an override (rule 12). */
  override_reason?: string | null;
  kickoff_waiver_reason?: string;
  correlation_id?: string;
}

export type ConfirmTierAndPlanResult =
  | { status: "approved"; tier: AssignTierResult | null; plan: ApprovePlanResult; confirmed_event_id: string }
  | { status: "replan"; tier: AssignTierResult; confirmed_event_id: string };

/** Records the tier and approves its plan. A tier unlike the plan's is recorded alone, and the caller redraws. */
export function confirmTierAndPlan(db: Db, input: ConfirmTierAndPlanInput): ConfirmTierAndPlanResult {
  const confirmed_by = input.confirmed_by?.trim();
  if (!confirmed_by) throw new Error("Confirming the tier and plan needs the person confirming them.");
  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, span("pursue_approved", "tier_assigned"), "Confirming the tier and plan");
  // D-545: with no plan yet, the tier and an empty plan are confirmed together.
  const hasPlan = !!db.select({ id: project_milestones.milestone_id }).from(project_milestones).where(eq(project_milestones.rfp_id, input.rfp_id)).get();
  const drafted = planTier(db, input.rfp_id) ?? rfp.support_tier;
  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  const changesTier = rfp.lifecycle_state === "pursue_approved" || rfp.support_tier !== input.tier;
  // D-558: what Undo (plan_unconfirm) puts back.
  const before: ConfirmedRecord["before"] = {
    lifecycle_state: rfp.lifecycle_state,
    support_tier: rfp.support_tier,
    assignment_id: currentTierAssignment(db, input.rfp_id)?.support_tier_assignment_id ?? null,
  };
  const confirmed = (outcome: ConfirmedRecord["outcome"], tier: AssignTierResult | null) =>
    recordEvent(db, {
      correlation_id,
      rfp_id: input.rfp_id,
      event_type: CONFIRMED_EVENT,
      actor_type: "user",
      actor_id: confirmed_by,
      reason: outcome === "replan" ? "Tier recorded; the plan is redrawn for it." : "Tier and plan confirmed.",
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      metadata: { outcome, before, assignment_id: tier?.assignment.support_tier_assignment_id ?? null } satisfies ConfirmedRecord,
    }).event_id;
  return db.transaction(() => {
    const tier = changesTier
      ? assignTier(db, { rfp_id: input.rfp_id, assigned_tier: input.tier, assigned_by: confirmed_by, override_reason: input.override_reason, correlation_id })
      : null;
    if (tier && hasPlan && drafted !== input.tier) return { status: "replan" as const, tier, confirmed_event_id: confirmed("replan", tier) };
    const plan = approvePlan(db, { rfp_id: input.rfp_id, approved_by: confirmed_by, kickoff_waiver_reason: input.kickoff_waiver_reason, correlation_id });
    return { status: "approved" as const, tier, plan, confirmed_event_id: confirmed("approved", tier) };
  });
}

/** D-220: the tier is set on its own from Plan & assign until the package goes out. */
export const TIER_CHANGE_STATES = span("planning", "submission_ready");

export interface SetTierInput {
  rfp_id: string;
  tier: SupportTier;
  set_by: string;
  /** Required for an override (rule 12). */
  override_reason?: string | null;
  correlation_id?: string;
}

export interface SetTierResult {
  tier: AssignTierResult;
  to_drafting: boolean;
}

/** D-220. An RFP still planning moves to drafting once its tier is recorded. */
export function setTier(db: Db, input: SetTierInput): SetTierResult {
  const set_by = input.set_by?.trim();
  if (!set_by) throw new Error("Setting the tier needs the person setting it.");
  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, TIER_CHANGE_STATES, "Setting the tier by itself");
  if (rfp.support_tier === input.tier) throw new Error(`The tier is already ${input.tier.replace(/_/g, " ")}.`);
  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  return db.transaction(() => {
    const tier = assignTier(db, { rfp_id: input.rfp_id, assigned_tier: input.tier, assigned_by: set_by, override_reason: input.override_reason, correlation_id });
    const to_drafting = rfp.lifecycle_state === "planning";
    if (to_drafting) {
      transition(db, {
        rfp_id: input.rfp_id,
        from: "planning",
        to: "drafting",
        correlation_id,
        actor_id: set_by,
        actor_type: "user",
        reason: "Tier recorded; the plan was already approved, so drafting can start.",
        metadata: { support_tier_assignment_id: tier.assignment.support_tier_assignment_id },
      });
    }
    return { tier, to_drafting };
  });
}

export function planFor(db: Db, rfp_id: string): { milestones: MilestoneRow[]; tasks: TaskRow[] } {
  return {
    milestones: db.select().from(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).orderBy(asc(project_milestones.planned_at)).all(),
    tasks: db.select().from(tasks).where(eq(tasks.rfp_id, rfp_id)).orderBy(asc(tasks.due_at)).all(),
  };
}

function requirementsSummary(inputs: DecisionInputs): string {
  const byCategory = Object.entries(inputs.counts.by_category)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  return [
    `${inputs.counts.total} requirements. By category: ${byCategory || "none"}.`,
    `Mandatory levels: ${Object.entries(inputs.counts.by_mandatory_level).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}.`,
    `${inputs.gates.length} gates, ${inputs.gates.filter((g) => g.final_disposition === "unresolved").length} still unresolved.`,
    timeToDeadline(inputs),
  ].join(" ");
}

function smeDomainRoles(inputs: DecisionInputs): string[] {
  const roles = new Set<string>(["rfp_lead", "proposal_writer"]);
  for (const category of Object.keys(inputs.counts.by_category)) {
    if (/secur|infosec|privacy/i.test(category)) roles.add("sme_infosec");
    if (/legal|contract|terms/i.test(category)) roles.add("sme_legal");
    if (/financ|pricing|cost/i.test(category)) roles.add("sme_pricing");
    if (/compliance|regulat/i.test(category)) roles.add("sme_compliance");
    if (/operation|staffing|service/i.test(category)) roles.add("sme_operations");
    if (/technolog|system|integration|it/i.test(category)) roles.add("sme_technology");
  }
  return [...roles];
}
