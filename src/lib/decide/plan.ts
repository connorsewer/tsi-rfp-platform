import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { project_milestones, tasks, workflow_events } from "@/lib/domain/schema";
import type * as E from "@/lib/domain/enums";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { kickoffAndProjectPlanGeneratorTask, type KickoffAndProjectPlanInput } from "@/lib/ai-gateway/tasks/kickoff-and-project-plan-generator";
import { decisionInputs, emit, loadRfp, requireState, transition, type DecisionInputs } from "./context";
import { TIER_DELIVERABLES, tierHistory } from "./tier";

/**
 * WO-decide items 6. AI-TASK-008 back-plans from the submission deadline; this
 * file holds the model to it. A plan that schedules work after the deadline is
 * not a plan, so every date is clamped here and the clamping is recorded —
 * the invariant belongs to the app, not to the prompt (plan §5b rule 3).
 *
 * `approvePlan` is the human act. When kick-off answers are on the record the kick-off
 * was held; otherwise approval records a waiver, with the person's reason when they gave one.
 */

export const ACTOR_ID = "decide.generatePlan";
export type MilestoneRow = typeof project_milestones.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;

const PLANNABLE_STATES = ["tier_assigned", "kickoff_pending", "planning", "drafting"] as const;

/** The submission milestone is the deadline itself and is never moved by a model. */
export const SUBMISSION_MILESTONE_TYPE = "submission";

/**
 * Sections of `Project Plan for Kick-off Call.dotx`, in the template's order.
 * The plan page renders in this order so Nikki reads the screen the way she
 * reads the document.
 */
export const KICKOFF_SECTIONS = [
  "Project plan for kick-off",
  "Kick-off questions",
  "Proposal gaps and assignments",
  "Required forms",
  "Required approvals",
  "Timeline",
] as const;

/** The template's kick-off questions, verbatim in order. Not model output. */
export const KICKOFF_QUESTIONS = [
  "Describe the services we are bidding on.",
  "Are we an incumbent or is this new business?",
  "What problem are we solving?",
  "What is our solution?",
  "What are the client's pain points?",
  "Who are our competitors?",
  "How will we position ourselves to differentiate us from our competitors?",
  "Is there any specific verbiage or images to use with this client?",
  "What key themes should our response include?",
  "Does the RFx include evaluation criteria?",
  "Are references required?",
  "Is an NDA required?",
  "Has the RFx been submitted to the pricing committee and legal?",
] as const;

export interface GeneratePlanResult {
  status: "ok" | "skipped";
  reason?: string;
  milestones: MilestoneRow[];
  tasks: TaskRow[];
  /** How many dates the model put past the deadline and this file pulled back. */
  clamped: number;
  /** True when no submission milestone came back and one was added at the deadline. */
  submission_milestone_added: boolean;
  cost_usd: number;
}

export async function generatePlan(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<GeneratePlanResult> {
  const inputs = decisionInputs(db, rfp_id);
  requireState(inputs.rfp, PLANNABLE_STATES, "A project plan");

  const deadline = inputs.rfp.submission_deadline;
  if (!deadline || Number.isNaN(new Date(deadline).getTime())) {
    return {
      status: "skipped",
      reason: "There is no submission deadline to plan backward from. Confirm the deadline on the extraction page first.",
      milestones: [],
      tasks: [],
      clamped: 0,
      submission_milestone_added: false,
      cost_usd: 0,
    };
  }

  const tier = inputs.rfp.support_tier ?? tierHistory(db, rfp_id)[0]?.assigned_tier;
  if (!tier) {
    return {
      status: "skipped",
      reason: "Assign a support tier before planning — the tier decides what the plan has to cover.",
      milestones: [],
      tasks: [],
      clamped: 0,
      submission_milestone_added: false,
      cost_usd: 0,
    };
  }

  const deadlineField = inputs.fields.find((f) => f.field_name === "submission_deadline");
  const taskInput: KickoffAndProjectPlanInput = {
    submission_deadline: deadline,
    deadline_source: deadlineField
      ? `${deadlineField.status}${deadlineField.confirmed_by ? ` by ${deadlineField.confirmed_by}` : ""}; source_reference_ids: ${deadlineField.source_reference_ids.join(", ") || "none"}`
      : "from the application record (typed or confirmed on the RFP)",
    tier,
    requirements_summary: requirementsSummary(inputs),
    owner_input: null,
    domain_owner_roles: smeDomainRoles(inputs),
    working_calendar_notes: `${TIER_DELIVERABLES[tier].length} tier deliverables to cover. No working-calendar system is connected; assume standard business days and say what you assumed.`,
  };

  const run = await gateway.generate(kickoffAndProjectPlanGeneratorTask, taskInput, { rfp_id, correlation_id });
  const out = run.output;
  if (out.status !== "ok" || !out.result) {
    return {
      status: "skipped",
      reason: out.failure ? `${out.failure.reason_code}: ${out.failure.summary}` : "The model returned no plan.",
      milestones: [],
      tasks: [],
      clamped: 0,
      submission_milestone_added: false,
      cost_usd: run.usage.cost_usd ?? 0,
    };
  }

  const plan = out.result;
  const deadlineMs = new Date(deadline).getTime();
  let clamped = 0;
  /** No date in the plan may sit past the deadline. An unparseable one becomes the deadline. */
  const backPlanned = (iso: string): string => {
    const t = new Date(iso).getTime();
    if (Number.isNaN(t) || t > deadlineMs) {
      clamped += 1;
      return deadline;
    }
    return new Date(t).toISOString();
  };

  // A re-plan replaces the generated plan rather than stacking a second copy.
  db.delete(tasks).where(eq(tasks.rfp_id, rfp_id)).run();
  db.delete(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).run();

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
        // The submission milestone is the deadline. Everything else lands at or before it.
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
    const startMs = new Date(t.start_at).getTime();
    const start_at = Number.isNaN(startMs) || startMs > new Date(due_at).getTime() ? due_at : new Date(startMs).toISOString();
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
      clamped_dates: clamped,
      submission_milestone_added,
      assumptions: plan.assumptions,
      ai_run_id: run.ai_run_id,
    },
  });

  return {
    status: "ok",
    milestones: milestoneRows,
    tasks: taskRows,
    clamped,
    submission_milestone_added,
    cost_usd: run.usage.cost_usd ?? 0,
  };
}

export interface ApprovePlanInput {
  rfp_id: string;
  /** A person. Plan approval is the gate into drafting. */
  approved_by: string;
  /** Why there was no kick-off, when no answers were recorded. Optional; recorded on the state change. */
  kickoff_waiver_reason?: string;
  correlation_id?: string;
}

export interface ApprovePlanResult {
  /** Every state the RFP passed through, in order. */
  states: E.RfpLifecycleState[];
  kickoff_waived: boolean;
}

/**
 * tier_assigned -> kickoff_pending -> planning -> drafting, in one approval.
 * D-066: with kick-off answers on the record, kickoff_pending -> planning says the kick-off
 * was held. Without them a `kickoff.waived` event carries the reason (the person's, or a
 * plain statement that none was given) and the state change repeats it.
 */
export function approvePlan(db: Db, input: ApprovePlanInput): ApprovePlanResult {
  const approved_by = input.approved_by?.trim();
  if (!approved_by) throw new Error("Plan approval needs the person approving it.");

  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, ["tier_assigned"], "Plan approval");

  const milestones = db.select().from(project_milestones).where(eq(project_milestones.rfp_id, input.rfp_id)).all();
  if (milestones.length === 0) throw new Error("Generate the project plan before approving it.");

  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  const actor = { actor_id: approved_by, actor_type: "user" as const };
  const held = db
    .select({ n: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "kickoff.answers_recorded")))
    .get();
  const waiver = held ? null : input.kickoff_waiver_reason?.trim() || "Approved without a kick-off. No reason given.";

  transition(db, {
    rfp_id: input.rfp_id,
    from: "tier_assigned",
    to: "kickoff_pending",
    correlation_id,
    ...actor,
    reason: `${approved_by} approved the project plan.`,
    metadata: { milestones: milestones.length },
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
    reason: waiver ? `Kickoff waived: ${waiver}` : "Kick-off held; the answers are on the record.",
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
    patch: { next_action: "Draft the responses", next_action_due_at: earliestMilestone(milestones) },
  });

  return { states: ["kickoff_pending", "planning", "drafting"], kickoff_waived: !!waiver };
}

export function planFor(db: Db, rfp_id: string): { milestones: MilestoneRow[]; tasks: TaskRow[] } {
  return {
    milestones: db.select().from(project_milestones).where(eq(project_milestones.rfp_id, rfp_id)).orderBy(asc(project_milestones.planned_at)).all(),
    tasks: db.select().from(tasks).where(eq(tasks.rfp_id, rfp_id)).orderBy(asc(tasks.due_at)).all(),
  };
}

function earliestMilestone(milestones: MilestoneRow[]): string | null {
  return milestones.map((m) => m.planned_at).sort()[0] ?? null;
}

/** Requirement counts plus the mandatory ones the plan has to leave room for. */
function requirementsSummary(inputs: DecisionInputs): string {
  const byCategory = Object.entries(inputs.counts.by_category)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  return [
    `${inputs.counts.total} requirements. By category: ${byCategory || "none"}.`,
    `Mandatory levels: ${Object.entries(inputs.counts.by_mandatory_level).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}.`,
    `${inputs.gates.length} gates, ${inputs.gates.filter((g) => g.final_disposition === "unresolved").length} still unresolved.`,
    inputs.days_remaining === null ? "Days remaining: unknown." : `Days remaining: ${inputs.days_remaining}.`,
  ].join(" ");
}

/** Owner roles the plan needs, derived from the requirement categories present. */
export function smeDomainRoles(inputs: DecisionInputs): string[] {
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
