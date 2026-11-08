import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { CRM_SYNC_ACTOR } from "@/lib/crm/adapter";
import { isPerson } from "@/lib/domain/charge";
import { CLOSED_STATES, isClosed, isDone, WENT_OUT_STATES } from "./lifecycle";

/**
 * D-437: the one list of RFP stage moves the app makes. `transition()` (decide/context.ts) refuses any
 * move not on it, and it is the only writer of `lifecycle_state` (moves.test.ts fails on another).
 *
 * The list holds the moves the code made before D-437 and nothing more: nothing new is allowed, and
 * nothing used before is taken away. A move from a stage to the same stage is not a move, so it is
 * never on the list and never refused by it.
 *
 * Each caller names its own move. The CRM import has three: `crm` on an RFP no person has worked on here,
 * `crm_forward` on one a person has (D-087: only forward to sent, won or lost, never from closed, never back),
 * and `crm_duplicate` for the copy an earlier import added.
 */

/** The event types that carry a stage move in previous_state and new_state. Every reader of "the last stage move" reads all of them. */
export const STAGE_EVENTS = ["rfp.state_changed", "final_qa.started", "submission.authorized", "submission.receipt_recorded", "outcome.recorded"] as const;
export type StageEvent = (typeof STAGE_EVENTS)[number];

const ALL: readonly RfpLifecycleState[] = RFP_LIFECYCLE_STATE;
const OPEN = ALL.filter((s) => !isDone(s));
const NOT_CLOSED = ALL.filter((s) => !isClosed(s));
const CLOSED = ALL.filter((s) => CLOSED_STATES.has(s));
const OUTCOMES: RfpLifecycleState[] = ["won_closed", "lost_closed", "withdrawn_closed", "cancelled_closed"];
/** A no-pursue may close an RFP up to its bid decision (decide/decision.ts PASSABLE_STATES). */
const UP_TO_DECISION: RfpLifecycleState[] = ["package_acquisition", "package_ready", "analysis_in_progress", "decision_package_ready", "decision_pending", "work_started_decision_pending"];
/** Authorize and the receipt run from drafting on (export/submission.ts AUTHORIZABLE_STATES). */
const FROM_DRAFTING: RfpLifecycleState[] = ["drafting", "owner_review", "domain_review", "final_qa", "submission_ready"];
/** Where the CRM import places a record (rfp/zoho-import.ts placeZohoRecord). */
export const CRM_PLACEMENTS: RfpLifecycleState[] = ["decision_pending", "planning", "owner_review", "final_qa", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "no_pursue_closed"];

export interface Move {
  from: readonly RfpLifecycleState[];
  to: readonly RfpLifecycleState[];
  /** "app": a person or the app's own step. "crm": the CRM import. */
  kind: "app" | "crm";
  /** Who makes it, as the code names it. */
  who: string;
}

/** Each move by the name its caller gives transition(). A caller may make only its own move. */
export const MOVES = {
  package_ready: { from: ["package_acquisition"], to: ["package_ready"], kind: "app", who: "package read (markPackageReady)" },
  analysis: { from: ["package_ready"], to: ["analysis_in_progress"], kind: "app", who: "package read (runExtraction)" },
  decision_package: { from: ["analysis_in_progress"], to: ["decision_package_ready"], kind: "app", who: "decision package (decide/package.ts)" },
  decision_ready: { from: ["decision_package_ready"], to: ["decision_pending"], kind: "app", who: "decision package (decide/package.ts)" },
  pre_decision: { from: ["decision_pending"], to: ["work_started_decision_pending"], kind: "app", who: "pre-decision work" },
  pursue: { from: ["decision_pending", "work_started_decision_pending"], to: ["pursue_approved"], kind: "app", who: "bid decision" },
  no_pursue: { from: UP_TO_DECISION, to: ["no_pursue_closed"], kind: "app", who: "no-pursue" },
  decision_revision: { from: ["pursue_approved", "tier_assigned", "kickoff_pending", "no_pursue_closed"], to: ["decision_pending", "pursue_approved", "no_pursue_closed"], kind: "app", who: "decision revision (revisionLanding)" },
  tier: { from: ["pursue_approved"], to: ["tier_assigned"], kind: "app", who: "tier" },
  kickoff: { from: ["tier_assigned"], to: ["kickoff_pending"], kind: "app", who: "plan approval" },
  planning: { from: ["kickoff_pending"], to: ["planning"], kind: "app", who: "plan approval" },
  drafting: { from: ["planning"], to: ["drafting"], kind: "app", who: "plan approval, tier change" },
  final_qa: { from: ["drafting", "owner_review", "domain_review"], to: ["final_qa"], kind: "app", who: "start final QA" },
  authorize: { from: FROM_DRAFTING, to: ["submission_ready"], kind: "app", who: "authorize" },
  receipt: { from: FROM_DRAFTING, to: ["awaiting_outcome"], kind: "app", who: "receipt" },
  // An outcome works on a closed RFP too (closedOk, D-181): Debrief changes an outcome.
  outcome: { from: ALL, to: OUTCOMES, kind: "app", who: "outcome, mismatch resolution" },
  past_deadline: { from: OPEN, to: ["awaiting_outcome", "no_pursue_closed"], kind: "app", who: "past deadline" },
  close: { from: NOT_CLOSED, to: ["withdrawn_closed", "cancelled_closed"], kind: "app", who: "close by hand" },
  // Only where handClose (rfp/close.ts) finds the hand close, and only back to the stage it closed from.
  reopen: { from: CLOSED, to: NOT_CLOSED, kind: "app", who: "reopen by hand" },
  crm: { from: ALL, to: CRM_PLACEMENTS, kind: "crm", who: "CRM sync, not worked" },
  crm_forward: { from: NOT_CLOSED, to: [...WENT_OUT_STATES] as RfpLifecycleState[], kind: "crm", who: "CRM sync, worked (crmMovesForward, D-087)" },
  crm_duplicate: { from: ALL, to: ["cancelled_closed"], kind: "crm", who: "duplicate close (closeDuplicate)" },
} as const satisfies Record<string, Move>;
export type MoveName = keyof typeof MOVES;

/**
 * Whether the list allows this move for the caller that names it. The same stage is never a move. Each pair
 * of stages is checked against the caller's own move only, so a receipt can never borrow the past-deadline move.
 */
export function canMove(from: RfpLifecycleState, to: RfpLifecycleState, move: MoveName): boolean {
  if (from === to) return true;
  const m: Move = MOVES[move];
  return m.from.includes(from) && m.to.includes(to);
}

/** The CRM import's own actors. A person who runs an import by hand is still a person, but the move is marked `via: "zoho_import"`. */
const IMPORT_ACTORS = new Set([CRM_SYNC_ACTOR, "zoho.import"]);
/** The CRM sync or the CRM import as the actor (Activity's Who column reads "CRM" for these). */
export const isCrmActor = (actor_id: string) => IMPORT_ACTORS.has(actor_id);

/**
 * The app's modules, as a system actor's `<module>.<function>` id starts (AGENTS.md). moves.test.ts fails
 * when src/lib gains a folder this list does not name.
 */
export const MODULES = [
  "actions", "activity", "agent", "ai-gateway", "ask", "ask-notes", "attached", "auth", "backup", "chain", "changes", "comments", "crm", "decide", "deps", "design",
  "domain", "draft", "email", "evals", "evidence", "exhibits", "export", "extract", "facts", "feedback", "format", "freshness", "go-no-go", "governance", "ingest",
  "insights", "intake", "keys", "library", "log", "media", "outcomes", "people", "policy", "portals", "radar", "retention", "retrieve", "review", "rfp", "settings",
  "shell", "text", "time", "today", "tour", "tsi", "write", "zoho",
] as const;
const MODULE_ID = new RegExp(`^(${MODULES.map((m) => m.replace(/-/g, "\\-")).join("|")})(\\.|$)`);

/**
 * A person's actor id, read from the id itself, never from the stored actor_type (the invariants plan, step E1):
 * not the system, not an agent, not the CRM import, and not a module's own `<module>.<function>`.
 */
export function isPersonActor(actor_id: string): boolean {
  return !!actor_id && isPerson(actor_id) && !IMPORT_ACTORS.has(actor_id) && !MODULE_ID.test(actor_id) && actor_id !== "selfcheck";
}

/** Whether a stage event came from the CRM import, by its marker or its actor. */
export function fromCrm(e: { actor_id: string; metadata: unknown }): boolean {
  return IMPORT_ACTORS.has(e.actor_id) || (e.metadata as { via?: unknown } | null)?.via === "zoho_import";
}


/**
 * The last stage move on record for an RFP: the newest STAGE_EVENTS event whose stage changed. An outcome
 * recorded without closing, or a re-authorization, keeps the stage, so it is not a move.
 */
export function lastStageMove(db: Db, rfp_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(
      and(
        eq(workflow_events.rfp_id, rfp_id),
        inArray(workflow_events.event_type, [...STAGE_EVENTS]),
        isNotNull(workflow_events.new_state),
        sql`coalesce(${workflow_events.previous_state}, '') != ${workflow_events.new_state}`,
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .get();
}
