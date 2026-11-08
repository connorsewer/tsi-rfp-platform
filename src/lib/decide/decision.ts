import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { bid_decisions, pre_decision_work_authorizations, rfp_opportunities } from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { emit, latestPackage, loadRfp, packageById, requireState, transition } from "./context";
import { stageRefusal, stageStatus, triageAttested } from "@/lib/ingest/stage-checks";

/**
 * WO-decide item 3. The pursue decision. AGENTS.md rule 12 and vault BR-002:
 * this is a form a person submits, with an actor and a rationale, every time.
 * There is no code path here that decides on its own, and the system's
 * recommendation is copied onto the row and kept even when it is overridden
 * (BR-005) so the override is still legible a year later.
 */

export type PursuitDecision = (typeof E.PURSUIT_DECISION)[number];
export type DecisionSource = (typeof E.DECISION_SOURCE)[number];
export type BidDecisionRow = typeof bid_decisions.$inferSelect;

/** A decision can be recorded while pre-decision work is running; that is the point of that state. */
const DECIDABLE_STATES = ["decision_pending", "work_started_decision_pending"] as const;
/** Whether the RFP waits on its pursue decision, so Decision offers the form (with a package; A5-07 below without one). */
export const canDecide = (state: string) => (DECIDABLE_STATES as readonly string[]).includes(state);

/**
 * Passing on a bid needs no decision package: a no-pursue can be recorded from any state
 * before the decision, package or not. Pursuing still rests on the package (and the Triage checks).
 */
const PASSABLE_STATES = ["package_acquisition", "package_ready", "analysis_in_progress", "decision_package_ready", ...DECIDABLE_STATES] as const satisfies readonly E.RfpLifecycleState[];
export const canPassWithoutPackage = (state: string) => (PASSABLE_STATES as readonly string[]).includes(state);

/**
 * D-091. A super admin may revise a recorded decision until the plan starts. Later, closing and
 * reopening the RFP is the way back. A revision is a new row; the one it replaces stays.
 */
const REVISABLE_STATES = ["pursue_approved", "tier_assigned", "kickoff_pending", "no_pursue_closed"] as const satisfies readonly E.RfpLifecycleState[];
export const canRevise = (state: string) => (REVISABLE_STATES as readonly string[]).includes(state);

/** Where a revision lands: a pursue keeps its tier and kickoff, a reopened no-pursue starts at pursue approved. */
function revisionLanding(decision: PursuitDecision, from: E.RfpLifecycleState): E.RfpLifecycleState {
  if (decision === "no_pursue") return "no_pursue_closed";
  if (decision === "needs_diligence" || decision === "park_pending_information") return "decision_pending";
  return from === "no_pursue_closed" ? "pursue_approved" : from;
}

const CONDITIONS = "Conditions to decide:";

/** Which lifecycle state each decision lands in. `null` = the RFP stays where it is. */
const LANDING: Record<PursuitDecision, E.RfpLifecycleState | null> = {
  pursue: "pursue_approved",
  conditional_pursue: "pursue_approved",
  no_pursue: "no_pursue_closed",
  needs_diligence: null,
  park_pending_information: null,
};

const DECISION_STATE: Record<PursuitDecision, (typeof E.DECISION_STATE)[number]> = {
  pursue: "pursue",
  conditional_pursue: "conditional_pursue",
  no_pursue: "no_pursue",
  needs_diligence: "diligence_in_progress",
  park_pending_information: "parked_pending_information",
};

/** What happens after each decision. The form prefills it; the person can change it. */
export const NEXT_ACTION: Record<PursuitDecision, string> = {
  pursue: "Confirm tier and plan",
  conditional_pursue: "Confirm tier and plan, and decide the conditions",
  no_pursue: "Closed. Record the outcome if the issuer asks why.",
  needs_diligence: "Finish the diligence, then decide",
  park_pending_information: "Chase the missing information, then decide",
};

export interface RecordBidDecisionInput {
  rfp_id: string;
  decision: PursuitDecision;
  decision_source: DecisionSource;
  /** Always a person. Never defaulted, never inferred (BR-002). */
  decision_owner_id: string;
  rationale: string;
  conditions?: string[];
  /** Defaults to the latest package for the RFP. */
  decision_package_id?: string | null;
  /** Required when the decision differs from the package's recommendation. */
  override_reason?: string | null;
  evidence_reference_ids?: string[];
  /** What the person says happens next. Falls back to the decision's default next step. */
  next_action?: string | null;
  correlation_id?: string;
  /** D-091. Set when a super admin revises the decision in force; the gate is the caller's. */
  revises?: boolean;
}

export interface RecordBidDecisionResult {
  bid_decision: BidDecisionRow;
  previous_state: E.RfpLifecycleState;
  new_state: E.RfpLifecycleState;
  override_flag: boolean;
}

export function recordBidDecision(db: Db, input: RecordBidDecisionInput): RecordBidDecisionResult {
  if (!E.PURSUIT_DECISION.includes(input.decision)) throw new Error("Choose a decision.");
  if (!E.DECISION_SOURCE.includes(input.decision_source)) throw new Error("Say where the decision came from.");
  const decision_owner_id = input.decision_owner_id?.trim();
  if (!decision_owner_id) throw new Error("A bid decision needs the person who made it. Nothing is recorded without one.");
  const rationale = input.rationale?.trim();
  if (!rationale) throw new Error("A bid decision needs a rationale.");

  const rfp = loadRfp(db, input.rfp_id);
  const revised = input.revises ? decisionHistory(db, input.rfp_id)[0] : undefined;
  if (input.revises) {
    if (!revised) throw new Error("There is no decision to revise yet. Record one first.");
    if (!canRevise(rfp.lifecycle_state)) throw new Error("The plan has started, so the decision cannot be revised here. Close the RFP, or reopen it, from its details.");
  } else if (input.decision === "no_pursue" && !latestPackage(db, input.rfp_id)) {
    requireState(rfp, PASSABLE_STATES, "A no-pursue decision");
  } else {
    requireState(rfp, DECIDABLE_STATES, "A bid decision");
  }

  // D-151: pursuing rests on a record of what the portal held. A no-pursue or a wait doesn't.
  if ((input.decision === "pursue" || input.decision === "conditional_pursue") && !triageAttested(db, input.rfp_id)) {
    throw new Error(`${stageRefusal(stageStatus(db, input.rfp_id, "triage")) ?? "Confirm the Triage checks before recording a pursue decision."} They are on Triage › Files and checks.`);
  }

  const pkg = input.decision_package_id ? packageById(db, input.decision_package_id) : latestPackage(db, input.rfp_id);
  if (!pkg && input.decision !== "no_pursue") throw new Error("Generate the decision package before recording a decision.");

  // With no package there is no suggestion to override: the row carries the decision itself as
  // the recommendation (the column is required) and the event says no package was read.
  const system_recommendation = pkg?.recommended_decision ?? input.decision;
  const override_flag = input.decision !== system_recommendation;
  const override_reason = input.override_reason?.trim() ?? "";
  if (override_flag && !override_reason) {
    throw new Error(
      `This decision differs from the package's recommendation (${system_recommendation.replace(/_/g, " ")}). Say why.`,
    );
  }

  const correlation_id = input.correlation_id ?? `decide-${input.rfp_id}`;
  const next_action = input.next_action?.trim() || NEXT_ACTION[input.decision];
  const row = db
    .insert(bid_decisions)
    .values({
      rfp_id: input.rfp_id,
      decision: input.decision,
      decision_source: input.decision_source,
      decision_owner_id,
      rationale,
      conditions: input.conditions ?? [],
      system_recommendation,
      decision_package_id: pkg?.decision_package_id ?? null,
      override_flag,
      override_reason: override_flag ? override_reason : null,
      evidence_reference_ids: input.evidence_reference_ids ?? [],
      next_action,
    })
    .returning()
    .get();

  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id,
    event_type: "bid_decision.recorded",
    actor_id: decision_owner_id,
    actor_type: "user",
    // The decision's own state, not the RFP's lifecycle — `rfp.state_changed` carries that.
    previous_state: rfp.decision_state,
    new_state: DECISION_STATE[input.decision],
    reason: rationale,
    related_object_type: "bid_decision",
    related_object_id: row.bid_decision_id,
    metadata: {
      decision: input.decision,
      decision_source: input.decision_source,
      system_recommendation,
      override_flag,
      override_reason: row.override_reason,
      conditions: row.conditions,
      decision_package_id: pkg?.decision_package_id ?? null,
      decision_package_version: pkg?.version ?? null,
      ...(pkg ? {} : { without_package: true }),
      lifecycle_state_at_decision: rfp.lifecycle_state,
      ...(revised ? { revises_bid_decision_id: revised.bid_decision_id, revised_decision: revised.decision } : {}),
    },
  });
  if (revised) {
    emit(db, {
      rfp_id: input.rfp_id,
      correlation_id,
      event_type: "bid_decision.revised",
      actor_id: decision_owner_id,
      actor_type: "user",
      previous_state: revised.decision,
      new_state: input.decision,
      reason: rationale,
      related_object_type: "bid_decision",
      related_object_id: row.bid_decision_id,
      metadata: { revises_bid_decision_id: revised.bid_decision_id },
    });
  }

  const target = revised ? revisionLanding(input.decision, rfp.lifecycle_state) : LANDING[input.decision];
  const landing = target === rfp.lifecycle_state ? null : target;
  const decision_state = DECISION_STATE[input.decision];

  if (landing) {
    transition(db, {
      move: revised ? "decision_revision" : input.decision === "no_pursue" ? "no_pursue" : "pursue",
      rfp_id: input.rfp_id,
      from: rfp.lifecycle_state,
      to: landing,
      correlation_id,
      actor_id: decision_owner_id,
      actor_type: "user",
      reason: rationale,
      metadata: { bid_decision_id: row.bid_decision_id, override_flag },
      patch: {
        decision_state,
        next_action,
        next_action_due_at: null,
        blocker: input.decision === "conditional_pursue" && row.conditions.length > 0 ? `${CONDITIONS} ${row.conditions.join("; ")}` : null,
      },
    });
  } else {
    // needs_diligence and park_pending_information leave the RFP where it is, and so does a
    // revision between pursue and conditional pursue: only the decision state and the next action move.
    db.update(rfp_opportunities)
      .set({
        decision_state,
        next_action,
        updated_at: new Date().toISOString(),
        // A revision swaps the conditions line and leaves any other blocker alone.
        ...(revised && (input.decision === "conditional_pursue" || rfp.blocker?.startsWith(CONDITIONS)) ? { blocker: input.decision === "conditional_pursue" && row.conditions.length > 0 ? `${CONDITIONS} ${row.conditions.join("; ")}` : null } : {}),
      })
      .where(eq(rfp_opportunities.rfp_id, input.rfp_id))
      .run();
  }

  // An open pre-decision authorization has served its purpose once a decision exists.
  db.update(pre_decision_work_authorizations)
    .set({ status: "decision_reached" })
    .where(and(eq(pre_decision_work_authorizations.rfp_id, input.rfp_id), eq(pre_decision_work_authorizations.status, "active")))
    .run();

  return {
    bid_decision: row,
    previous_state: rfp.lifecycle_state,
    new_state: landing ?? rfp.lifecycle_state,
    override_flag,
  };
}

/** Every decision for the RFP, newest first. The page shows the recommendation each one overrode. */
export function decisionHistory(db: Db, rfp_id: string): BidDecisionRow[] {
  return db.select().from(bid_decisions).where(eq(bid_decisions.rfp_id, rfp_id)).orderBy(desc(bid_decisions.decided_at), sql`rowid desc`).all();
}
