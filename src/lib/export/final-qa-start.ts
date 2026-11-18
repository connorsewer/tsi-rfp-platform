import { and, desc, eq, inArray } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState, Via } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import { doneCounts } from "@/lib/review/question-done";
import { span } from "@/lib/rfp/lifecycle";
import { stageCard } from "@/lib/ingest/stage-checks";
import { ADDENDA_CHECK, sendChecksAtApproval } from "./send-rules";

/**
 * D-528 (B9). Final QA starts by itself: the person's act that makes the last question done (D-480),
 * an approval or a file tied in its slot, moves the RFP to `final_qa` and records `final_qa.started`
 * in that act's own transaction, under that person's name. The act's way back (Send back, Untie, or
 * Undo this turn) moves it back, while final QA is not signed off. Nothing here runs on a page load or
 * in the background: only these acts and their ways back call it.
 *
 * Off (`policy.final_qa.starts_itself`, on since Connor's go on 18 Nov; env `FINAL_QA_START=itself` turns it on, `press`
 * keeps it off), a person presses Start as
 * before, and the start, the sign-off and the send check what they checked before.
 */
export function qaStartsItself(): boolean {
  const env = process.env.FINAL_QA_START?.trim();
  return env === "itself" || (env !== "press" && policy.final_qa.starts_itself.value);
}

/**
 * The Draft and Review check cards Final QA shows, and whether they hold its own acts. D-151: the Draft
 * checks stand before the start, the Review checks before the sign-off. D-528 (B16): while final QA starts by
 * itself they stand before sending instead, so they show once final QA is ready and hold nothing here. D-529
 * (B11): while the send reads the checks made at approval, only an unread addendum still stands.
 */
export function finalQaCards(db: Db, rfp_id: string, state: "not_ready" | "ready" | "in_qa" | "signed_off") {
  const atApproval = sendChecksAtApproval();
  const addenda = () => stageCard(db, rfp_id, "review", { before: "sending", only: [ADDENDA_CHECK] });
  if (!qaStartsItself())
    return {
      draft: state === "ready" ? stageCard(db, rfp_id, "draft") : null,
      // After the sign-off an unread addendum still stops the send, so its one check stays here to confirm.
      review: state === "in_qa" ? stageCard(db, rfp_id, "review") : state === "signed_off" && atApproval ? addenda() : null,
      hold: true,
    };
  if (state === "not_ready") return { draft: null, review: null, hold: false };
  return {
    draft: atApproval ? null : stageCard(db, rfp_id, "draft", { before: "sending" }),
    review: atApproval ? addenda() : stageCard(db, rfp_id, "review", { before: "sending" }),
    hold: false,
  };
}

/** Final QA can start from here: drafting and the review states before it. */
const STARTABLE = span("drafting", "domain_review");
/** Final QA starts from this state once every question is done. */
export function qaStartable(state: RfpLifecycleState): boolean {
  return STARTABLE.includes(state);
}

/** The reason a start by itself carries, which Activity shows. */
export const STARTED_BY_LAST_DONE = "Every question is done.";

/** The act that made the last question done: an approved answer, or a tie that filled a slot. */
export type DoneBy = { response_item_id: string; tie_id?: never } | { tie_id: string; response_item_id?: never };

/**
 * Called inside the act's transaction, after its own write. Moves the RFP to final QA when the switch
 * is on, the RFP can start final QA, and every question is now done. Returns whether it moved.
 */
export function startWhenDone(db: Db | Tx, input: { rfp_id: string; actor_id: string; correlation_id: string; by: DoneBy }): boolean {
  if (!qaStartsItself()) return false;
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp || !qaStartable(rfp.state)) return false;
  const { questions, done } = doneCounts(db as Db, input.rfp_id);
  if (questions === 0 || done < questions) return false;
  db.update(rfp_opportunities).set({ lifecycle_state: "final_qa", updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "final_qa.started",
    actor_id: input.actor_id,
    correlation_id: input.correlation_id,
    previous_state: rfp.state,
    new_state: "final_qa",
    reason: STARTED_BY_LAST_DONE,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    metadata: { questions, started_by_last_done: input.by },
  });
  return true;
}

/** The act a start by itself names, or null for a start a person pressed. */
const startedBy = (e: Pick<WorkflowEventRow, "metadata">): DoneBy | null => {
  const by = (e.metadata as Record<string, unknown> | null)?.started_by_last_done;
  return by && typeof by === "object" ? (by as DoneBy) : null;
};

/** The newest start of final QA, while it still stands: the RFP in final QA and no sign-off after it. */
function standingStart(db: Db | Tx, rfp_id: string): WorkflowEventRow | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || rfp.state !== "final_qa") return null;
  const newest = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["final_qa.started", "final_qa.signed_off"])))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return newest?.event_type === "final_qa.started" && newest.previous_state ? newest : null;
}

/** Puts the RFP back where the start found it, with an event naming the start it reverses. */
function moveBack(db: Db | Tx, rfp_id: string, start: WorkflowEventRow, event: { actor_id: string; correlation_id: string; via?: Via; reason: string; metadata: Record<string, unknown> }): void {
  db.update(rfp_opportunities).set({ lifecycle_state: start.previous_state as RfpLifecycleState, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
  recordEvent(db, {
    rfp_id,
    event_type: "rfp.state_changed",
    actor_id: event.actor_id,
    correlation_id: event.correlation_id,
    ...(event.via ? { via: event.via } : {}),
    previous_state: "final_qa",
    new_state: start.previous_state,
    reason: event.reason,
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: { reverses: start.event_id, reverses_type: start.event_type, ...event.metadata },
  });
}

/**
 * Called inside the way back's transaction (Send back, Untie). When the standing start of final QA was
 * this very act's, the RFP goes back to the state it started from. Any other way back leaves final QA
 * where it is: the sign-off then waits for the question, as it always has. Returns whether it moved.
 */
export function reopenWhenUndone(db: Db | Tx, input: { rfp_id: string; actor_id: string; correlation_id: string; by: DoneBy }): boolean {
  const start = standingStart(db, input.rfp_id);
  const by = start && startedBy(start);
  if (!start || !by || (input.by.response_item_id ? by.response_item_id !== input.by.response_item_id : by.tie_id !== input.by.tie_id)) return false;
  moveBack(db, input.rfp_id, start, { actor_id: input.actor_id, correlation_id: input.correlation_id, reason: "An approval or a file was taken back, so not every question is done. Final QA waits again.", metadata: { ...input.by } });
  return true;
}

/**
 * Undo this turn of the act that started final QA by itself: the start is the newest change of that
 * turn, so it is taken back first, then the act. A start a person pressed is not Undo's.
 */
const reverseStarted: Reverser = (db, e, by) => {
  const start = e.rfp_id ? standingStart(db, e.rfp_id) : null;
  if (!start || !e.rfp_id || start.event_id !== e.event_id) return { ok: false, why: "Final QA has moved on since it started, so it stays." };
  moveBack(db, e.rfp_id, start, { actor_id: by.principal.actor_id, correlation_id: by.principal.correlation_id, via: by.principal.via, reason: by.reason ?? UNDID, metadata: reverses(e, by) });
  return { ok: true };
};
reverseStarted.takes = (e) => startedBy(e) !== null;

/** D-528's reverser, for Undo this turn. */
export const FINAL_QA_REVERSERS = { "final_qa.started": reverseStarted };
