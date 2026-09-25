import type { RfpLifecycleState } from "@/lib/domain/enums";

/**
 * The one place that says which lifecycle states are open, sent or closed. Every list, count,
 * act and menu reads these, so a finished RFP leaves all of them at once. `lifecycle.test.ts`
 * fails when a file spells out its own copy.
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

/** For `notInArray` / `inArray` in queries. */
export const states = (set: ReadonlySet<string>): RfpLifecycleState[] => [...set] as RfpLifecycleState[];
