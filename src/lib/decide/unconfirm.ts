import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type * as E from "@/lib/domain/enums";
import { jobs, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { label } from "@/lib/rfp/labels";
import { stageLabel, stageOfState } from "@/lib/rfp/stages";
import { isClosed } from "@/lib/rfp/lifecycle";
import { emit, loadRfp, transition } from "./context";
import { currentTierAssignment, withdrawTierAssignment } from "./tier";

/**
 * D-558. Undo of "Confirm tier and plan" (plan_unconfirm), a way back act like Reopen is for Close.
 * The confirm records one `plan.confirmed` event with what it found (`before`) and the tier assignment
 * it made. Undo reads the newest confirm not yet undone and puts back the state, the next action and,
 * while the confirm's assignment is still the one in force, the tier. Drafts stay, the kick-off waiver
 * stays on the record, and plan edits made since stay. A first-drafts or plan job the confirm started
 * that is still waiting its turn is cancelled; one already running finishes, and what it writes stays.
 */

export const CONFIRMED_EVENT = "plan.confirmed" satisfies E.WorkflowEventType;
const UNCONFIRMED_EVENT = "plan.unconfirmed" satisfies E.WorkflowEventType;

/** The metadata of a `plan.confirmed` event. */
export interface ConfirmedRecord {
  outcome: "approved" | "replan";
  before: {
    lifecycle_state: E.RfpLifecycleState;
    support_tier: (typeof E.SUPPORT_TIER)[number] | null;
    /** The assignment in force before the confirm, or null when there was none. */
    assignment_id: string | null;
    next_action: string | null;
    next_action_due_at: string | null;
  };
  /** The assignment the confirm made, or null when it kept the tier on record. */
  assignment_id: string | null;
}

/** The job the confirm started (first drafts, or the plan redraw) carries the confirm's event id, so Undo cancels that job and no other. */
export const BY_CONFIRM = "by_confirm";

/** Tags the job a confirm started, so its Undo can find it while it is still waiting. */
export function tagConfirmJob(db: Db, job_id: string, confirmed_event_id: string): void {
  db.update(jobs)
    .set({ payload: sql`json_set(${jobs.payload}, ${`$.${BY_CONFIRM}`}, ${confirmed_event_id})` })
    .where(eq(jobs.job_id, job_id))
    .run();
}

type Confirmed = { sequence: number; event_id: string; record: ConfirmedRecord };

/** The newest confirm on the RFP that no Undo has taken back yet, or null. */
export function lastConfirm(db: Db, rfp_id: string): Confirmed | null {
  const [last] = db
    .select({ sequence: workflow_events.sequence, event_id: workflow_events.event_id, event_type: workflow_events.event_type, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, [CONFIRMED_EVENT, UNCONFIRMED_EVENT])))
    .orderBy(desc(workflow_events.sequence))
    .limit(1)
    .all();
  // Each Undo takes back the newest confirm, so the newest of the two events says whether one is left to undo.
  if (!last || last.event_type !== CONFIRMED_EVENT) return null;
  return { sequence: last.sequence, event_id: last.event_id, record: last.metadata as unknown as ConfirmedRecord };
}

/** Why Undo cannot run now, in one sentence, or null when it can. */
export function unconfirmRefusal(db: Db, rfp_id: string): string | null {
  const rfp = loadRfp(db, rfp_id);
  if (isClosed(rfp.lifecycle_state)) return "This RFP is closed. Reopen it first.";
  const confirm = lastConfirm(db, rfp_id);
  if (!confirm) return "There is no Confirm tier and plan to undo on this RFP.";
  // The confirm left the RFP drafting (approved) or with its tier recorded (replan). Any move since is someone else's.
  const moved = db
    .select({ n: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "rfp.state_changed"), gt(workflow_events.sequence, confirm.sequence)))
    .get();
  const expected = confirm.record.outcome === "approved" ? "drafting" : "tier_assigned";
  if (moved || rfp.lifecycle_state !== expected) {
    const stage = stageLabel(stageOfState(rfp.lifecycle_state));
    return `The RFP has moved on to ${stage} since. Set the tier from Plan & assign.`;
  }
  return null;
}

export interface UnconfirmResult {
  ok: boolean;
  message: string;
}

/** Undo of Confirm tier and plan. One transaction; a second tab that moved the RFP on loses cleanly. */
export function unconfirmTierAndPlan(db: Db, input: { rfp_id: string; actor_id: string }): UnconfirmResult {
  const refusal = unconfirmRefusal(db, input.rfp_id);
  if (refusal) return { ok: false, message: refusal };
  const confirm = lastConfirm(db, input.rfp_id)!;
  const { record } = confirm;
  const correlation_id = `undo-confirm-${input.rfp_id}-${Date.now()}`;
  const actor = { actor_id: input.actor_id, actor_type: "user" as const };

  return db.transaction(() => {
    const back = record.before.lifecycle_state;
    const from = record.outcome === "approved" ? "drafting" : "tier_assigned";
    const patch = { next_action: record.before.next_action, next_action_due_at: record.before.next_action_due_at };
    if (from !== back) {
      transition(db, {
        rfp_id: input.rfp_id,
        from,
        to: back,
        correlation_id,
        ...actor,
        reason: `${input.actor_id} undid Confirm tier and plan.`,
        metadata: { undoes: confirm.event_id },
        patch,
      });
    } else {
      db.update(rfp_opportunities).set({ ...patch, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
    }

    // The tier goes back only while the confirm's assignment is still the one in force: a tier set since stays.
    let tier: "back" | "kept" | "none" = "none";
    if (record.assignment_id) {
      const current = currentTierAssignment(db, input.rfp_id);
      if (current?.support_tier_assignment_id === record.assignment_id) {
        withdrawTierAssignment(db, record.assignment_id);
        const now = currentTierAssignment(db, input.rfp_id);
        db.update(rfp_opportunities).set({ support_tier: now?.assigned_tier ?? null }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
        emit(db, {
          rfp_id: input.rfp_id,
          correlation_id,
          event_type: "support_tier.withdrawn",
          ...actor,
          reason: now ? `Undo of Confirm tier and plan; ${label(now.assigned_tier).toLowerCase()} is the tier again.` : "Undo of Confirm tier and plan; no tier is recorded now.",
          related_object_type: "support_tier_assignment",
          related_object_id: record.assignment_id,
          metadata: { undoes: confirm.event_id, tier_now: now?.assigned_tier ?? null, assignment_now: now?.support_tier_assignment_id ?? null },
        });
        tier = "back";
      } else tier = "kept";
    }

    // The job the confirm started: cancelled while it waits its turn; a running one finishes and its drafts stay.
    const started = db
      .select({ job_id: jobs.job_id, status: jobs.status, kind: jobs.kind })
      .from(jobs)
      .where(and(eq(jobs.rfp_id, input.rfp_id), sql`json_extract(${jobs.payload}, ${`$.${BY_CONFIRM}`}) = ${confirm.event_id}`))
      .all();
    const waiting = started.filter((j) => j.status === "queued");
    if (waiting.length) {
      db.update(jobs)
        .set({ status: "cancelled", progress_message: "Stopped before it started: Confirm tier and plan was undone.", finished_at: new Date().toISOString() })
        .where(inArray(jobs.job_id, waiting.map((j) => j.job_id)))
        .run();
    }
    const running = started.some((j) => j.status === "running");

    const drafted = db
      .select({ n: sql<number>`count(*)` })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, input.rfp_id), eq(workflow_events.event_type, "response_item.drafted"), gt(workflow_events.sequence, confirm.sequence)))
      .get()!.n;

    emit(db, {
      rfp_id: input.rfp_id,
      correlation_id,
      event_type: UNCONFIRMED_EVENT,
      ...actor,
      previous_state: from,
      new_state: back,
      reason: "Confirm tier and plan undone.",
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      metadata: { undoes: confirm.event_id, tier, cancelled_jobs: waiting.map((j) => j.job_id), running: running },
    });

    const parts = [record.outcome === "approved" ? "The RFP is back at Plan & assign." : "The tier is taken back."];
    if (tier === "kept") parts.push("The tier stays as it was set since.");
    if (drafted) parts.push(drafted === 1 ? "The 1 answer drafted since stays as it is." : `The ${drafted} answers drafted since stay as they are.`);
    if (running) parts.push("Work already running finishes, and what it writes stays.");
    return { ok: true, message: parts.join(" ") };
  });
}
