import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { workflow_events } from "@/lib/domain/schema";
import type { Principal } from "./principal";

/**
 * What a reverse is, for Undo this turn. An act Undo can reverse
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

/** What a reverse takes back: an Ask turn or a page's batch (`undoes_turn`), or a background run (`undoes_run`, D-506). */
type Undoes = { undoes_turn: string; undoes_run?: never } | { undoes_run: string; undoes_turn?: never };

export type Reversing = Undoes & {
  /** The person undoing, as Ask: their events say `via: "ask"` and carry no turn. */
  principal: Principal;
  /** The reason the reversing event carries, when it isn't Ask's Undo this turn (a page's Undo, Take back this run). */
  reason?: string;
};

export type Reverser = ((db: Db, event: WorkflowEventRow, by: Reversing) => Reversal) & {
  /** Whether it takes this event at all: one it doesn't take was never Undo's to reverse. Left out, it takes every event of its type. */
  takes?: (event: WorkflowEventRow) => boolean;
};

/** The reason a reversing event carries, which Activity shows beside it. */
export const UNDID = "Undo this turn in Ask put this back.";

/** The metadata every reversing event carries: the event it reverses, that event's kind, and the turn or run it undoes. */
export const reverses = (event: Pick<WorkflowEventRow, "event_id" | "event_type">, by: Undoes) => ({
  reverses: event.event_id,
  reverses_type: event.event_type,
  ...(by.undoes_run ? { undoes_run: by.undoes_run } : { undoes_turn: by.undoes_turn }),
});

/** The kind of event a reversing event took back, so a reader can say "Undid …"; null for any other event. */
export function reversedType(event: { metadata: unknown }): string | null {
  const m = (event.metadata ?? {}) as Record<string, unknown>;
  return typeof m.reverses === "string" && typeof m.reverses_type === "string" ? m.reverses_type : null;
}

/**
 * The events a reader of the record counts, from a list it read in order: a reversing event and the
 * event it reverses cancel out, so a change Undo this turn took back reads as never made.
 * The list must hold both kinds of event: the reverse of an add is a remove, and of an edit an edit.
 */
export function withoutReversed<E extends { event_id: string; metadata: unknown }>(events: readonly E[]): E[] {
  const cancelled = new Set(
    events.flatMap((e) => {
      const id = (e.metadata as { reverses?: unknown } | null)?.reverses;
      return typeof id === "string" ? [id, e.event_id] : [];
    }),
  );
  return events.filter((e) => !cancelled.has(e.event_id));
}

/** Whether a reversing event already names this event, so a page's Undo says it is undone instead of running twice. */
export function alreadyReversed(db: Db, rfp_id: string, event_id: string): boolean {
  return (
    db
      .select({ id: workflow_events.event_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), sql`json_extract(${workflow_events.metadata}, '$.reverses') = ${event_id}`))
      .get() !== undefined
  );
}

/** One reverser for an event type several acts write: the first that takes the event reverses it, and one no reverser takes is not Undo's. */
export function firstTaking(...reversers: Reverser[]): Reverser {
  const pick = (e: WorkflowEventRow) => reversers.find((r) => !r.takes || r.takes(e));
  const one: Reverser = (db, e, by) => {
    const r = pick(e);
    return r ? r(db, e, by) : { ok: false, why: "That change cannot be undone here." };
  };
  one.takes = (e) => pick(e) !== undefined;
  return one;
}
