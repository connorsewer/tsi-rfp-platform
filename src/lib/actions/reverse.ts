import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import type { Principal } from "./principal";

/**
 * WO-ask step 2 (S2c). What a reverse is, for Undo this turn. An act Undo can reverse
 * (`undo: "reversed"`) writes events a reverser takes back one at a time, newest first: it puts the
 * record back to exactly what the event says it was and appends one event naming the event it
 * reverses (`reverses`) and the turn it undoes (`undoes_turn`). The record keeps both; nothing in it
 * is deleted. A reverse runs only while the record still holds what the event left, so it never
 * writes over another person's work: it says why the change stays instead.
 */

/**
 * Whether a reverse ran, or why the change stays, in the app's words. A change that stays stops
 * Undo there, so nothing older is reversed under it, unless it says `alone`: a record nothing else
 * in the turn built on (one draft of Draft all's), which stays by itself while Undo goes on.
 */
export type Reversal = { ok: true } | { ok: false; why: string; alone?: true };

export interface Reversing {
  /** The person undoing, as Ask: their events say `via: "ask"` and carry no turn. */
  principal: Principal;
  undoes_turn: string;
}

export type Reverser = (db: Db, event: WorkflowEventRow, by: Reversing) => Reversal;

/** The reason a reversing event carries, which Activity shows beside it. */
export const UNDID = "Undo this turn in Ask put this back.";

/** The metadata every reversing event carries: the event it reverses, that event's kind, and the turn it undoes. */
export const reverses = (event: Pick<WorkflowEventRow, "event_id" | "event_type">, by: Pick<Reversing, "undoes_turn">) => ({
  reverses: event.event_id,
  reverses_type: event.event_type,
  undoes_turn: by.undoes_turn,
});

/** The kind of event a reversing event took back, so a reader can say "Undid …"; null for any other event. */
export function reversedType(event: { metadata: unknown }): string | null {
  const m = (event.metadata ?? {}) as Record<string, unknown>;
  return typeof m.reverses === "string" && typeof m.reverses_type === "string" ? m.reverses_type : null;
}
