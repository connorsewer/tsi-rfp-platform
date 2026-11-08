import { desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { pre_decision_work_authorizations } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { emit, loadRfp, requireState, transition } from "./context";

/**
 * WO-decide item 4. Work before a decision is allowed, but only when a person
 * authorizes it, with a cap, a deadline and an escalation owner (vault BR-006).
 * The RFP moves into `work_started_decision_pending` so the board never shows
 * this work as if the decision were already made.
 */

export type PreDecisionAuthRow = typeof pre_decision_work_authorizations.$inferSelect;

export interface AuthorizePreDecisionWorkInput {
  rfp_id: string;
  /** A person. The authorization is theirs. */
  authorized_by: string;
  effort_cap_hours?: number;
  decision_due_at?: string;
  permitted_task_types?: string[];
  prohibited_task_types?: string[];
  escalation_owner_id?: string;
  /** Why the work starts before the decision. Carried on the event. */
  rationale?: string;
  correlation_id?: string;
}

export interface AuthorizePreDecisionWorkResult {
  authorization: PreDecisionAuthRow;
  previous_state: string;
  new_state: string;
}

export function authorizePreDecisionWork(db: Db, input: AuthorizePreDecisionWorkInput): AuthorizePreDecisionWorkResult {
  const authorized_by = input.authorized_by?.trim();
  if (!authorized_by) throw new Error("Pre-decision work needs the person authorizing it.");

  const rfp = loadRfp(db, input.rfp_id);
  requireState(rfp, ["decision_pending"], "Pre-decision work authorization");

  const effort_cap_hours = input.effort_cap_hours ?? policy.decision.pre_decision_effort_cap_hours.value;
  if (!(effort_cap_hours > 0)) throw new Error("The effort cap has to be more than zero hours.");

  const decision_due_at =
    input.decision_due_at ?? new Date(Date.now() + policy.decision.decision_sla_hours.value * 3_600_000).toISOString();
  const escalation_owner_id = input.escalation_owner_id?.trim() || rfp.opportunity_owner_id || authorized_by;
  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;

  const row = db
    .insert(pre_decision_work_authorizations)
    .values({
      rfp_id: input.rfp_id,
      authorized_by,
      decision_due_at,
      permitted_task_types: input.permitted_task_types ?? [...policy.decision.pre_decision_permitted_task_types.value],
      prohibited_task_types: input.prohibited_task_types ?? [...policy.decision.pre_decision_prohibited_task_types.value],
      effort_cap_hours,
      // The authorization expires when the decision is due. Nothing runs past it.
      expiration_at: decision_due_at,
      escalation_owner_id,
      status: "active",
    })
    .returning()
    .get();

  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id,
    event_type: "predecision_work.authorized",
    actor_id: authorized_by,
    actor_type: "user",
    reason: input.rationale?.trim() || `Up to ${effort_cap_hours} hours before the decision, due ${decision_due_at}.`,
    related_object_type: "pre_decision_work_authorization",
    related_object_id: row.authorization_id,
    metadata: {
      effort_cap_hours,
      decision_due_at,
      permitted_task_types: row.permitted_task_types,
      prohibited_task_types: row.prohibited_task_types,
      escalation_owner_id,
      rationale: input.rationale?.trim() || null,
      effort_cap_policy_status: policy.decision.pre_decision_effort_cap_hours.status,
    },
  });

  transition(db, {
    move: "pre_decision",
    rfp_id: input.rfp_id,
    from: "decision_pending",
    to: "work_started_decision_pending",
    correlation_id,
    actor_id: authorized_by,
    actor_type: "user",
    reason: `${authorized_by} authorized up to ${effort_cap_hours} hours before the decision.`,
    metadata: { authorization_id: row.authorization_id },
    patch: {
      work_started_before_decision: true,
      decision_state: "work_started_decision_pending",
      next_action: "Record the pursue decision",
      next_action_due_at: decision_due_at,
    },
  });

  return { authorization: row, previous_state: "decision_pending", new_state: "work_started_decision_pending" };
}

/** The active authorization, or the most recent one. The page shows the cap against it. */
export function latestAuthorization(db: Db, rfp_id: string): PreDecisionAuthRow | null {
  return (
    db
      .select()
      .from(pre_decision_work_authorizations)
      .where(eq(pre_decision_work_authorizations.rfp_id, rfp_id))
      .orderBy(desc(pre_decision_work_authorizations.authorized_at))
      .get() ?? null
  );
}
