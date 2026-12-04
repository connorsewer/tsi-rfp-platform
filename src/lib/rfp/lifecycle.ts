import { RFP_LIFECYCLE_STATE, type RfpLifecycleState } from "@/lib/domain/enums";

/**
 * The one place that says which lifecycle states are open, sent or closed, and which part of the work
 * a state is in (`span`, D-482). Every list, count, act and menu reads these, so a finished RFP leaves
 * all of them at once and a rule about a part of the work changes in one place. `lifecycle.test.ts`
 * fails when a file spells out its own list of states.
 */

const AWAITING: RfpLifecycleState[] = ["submitted", "awaiting_outcome"];
const CLOSED: RfpLifecycleState[] = ["no_pursue_closed", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"];

/** Submitted and waiting to hear: not work, not closed. */
export const AWAITING_STATES: ReadonlySet<string> = new Set(AWAITING);
/** Settled: an outcome, a pass, a cancel or a withdrawal. */
export const CLOSED_STATES: ReadonlySet<string> = new Set(CLOSED);
/** Nothing left to do before the deadline: sent or closed. */
export const DONE_STATES: ReadonlySet<string> = new Set([...AWAITING, ...CLOSED]);
/** The bid went out: sent, then won or lost. What past-bid reuse and win counts read. */
export const WENT_OUT_STATES: ReadonlySet<string> = new Set([...AWAITING, "won_closed", "lost_closed"]);

const has = (set: ReadonlySet<string>) => (s: string | null | undefined) => !!s && set.has(s);
export const isAwaiting = has(AWAITING_STATES);
export const isClosed = has(CLOSED_STATES);
export const isDone = has(DONE_STATES);
export const wentOut = has(WENT_OUT_STATES);
/** Still being worked: the RFPs list opens on these, and every work view reads only these. */
export const isLive = (s: string | null | undefined) => !isDone(s);

const OUTCOME_STATE = { won: "won_closed", lost: "lost_closed", withdrawn: "withdrawn_closed", cancelled: "cancelled_closed" } as const satisfies Record<string, RfpLifecycleState>;

/**
 * D-613. The state an outcome closes an RFP into, or null when the RFP stays where it is: an unknown outcome closes
 * nothing, and an RFP TSI passed on stays passed on, because there was no bid to win, lose, withdraw or see cancelled.
 * The outcome itself is still recorded (D-545). Between the other closed states an outcome moves freely: a person
 * correcting lost to won is the point of resolving a mismatch.
 */
export function outcomeState(from: RfpLifecycleState, outcome: string | null | undefined): RfpLifecycleState | null {
  if (from === "no_pursue_closed") return null;
  return OUTCOME_STATE[outcome as keyof typeof OUTCOME_STATE] ?? null;
}

/** For `notInArray` / `inArray` in queries. */
export const states = (set: ReadonlySet<string>): RfpLifecycleState[] => [...set] as RfpLifecycleState[];

/**
 * D-482. The order an RFP moves through: the enum's order, with the closed states left out, since a
 * closed RFP sits outside it.
 */
const ORDER: readonly RfpLifecycleState[] = RFP_LIFECYCLE_STATE.filter((s) => !CLOSED.includes(s));

/**
 * Every state from `first` to `last` in the order an RFP moves through, both included. A rule about a
 * part of the work names its first and last state here instead of listing the states between them.
 */
export function span(first: RfpLifecycleState, last: RfpLifecycleState): readonly RfpLifecycleState[] {
  const from = ORDER.indexOf(first);
  const to = ORDER.indexOf(last);
  if (from < 0 || to < from) throw new Error(`There is no span of open states from ${first} to ${last}.`);
  return Object.freeze(ORDER.slice(from, to + 1));
}

/** Before the bid decision: the package comes in, is read, and waits on a person's pursue or pass (D-151). */
export const BEFORE_DECISION = span("package_acquisition", "work_started_decision_pending");
