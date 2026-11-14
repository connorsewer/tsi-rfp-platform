import { and, asc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, withoutReversed, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { requirements, workflow_events } from "@/lib/domain/schema";

/**
 * D-523 (the Plan page): a tick per row, so a person can work down the list against the RFP and see where they are.
 * The tick lives only in the record: each tick or untick is one `requirement.checked` event, read with withoutReversed,
 * so Undo takes it back and nothing else (drafting, a re-read, Take back) ever moves it. It is shared: everyone sees
 * who ticked a row and when. A ticked row goes quiet on the page; it never leaves the list.
 */

export const CHECKED_EVENT = "requirement.checked";

/** Who ticked a row last, and when. */
export type Checked = { by: string; at: string };

/** The ticked rows on this RFP, by requirement id. */
export function checkedRows(db: Db, rfp_id: string): Map<string, Checked> {
  const events = withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, by: workflow_events.actor_id, at: workflow_events.event_at, state: workflow_events.new_state, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, CHECKED_EVENT)))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  );
  const out = new Map<string, Checked>();
  for (const e of events) {
    if (!e.id) continue;
    if (e.state === "checked") out.set(e.id, { by: e.by, at: e.at });
    else out.delete(e.id);
  }
  return out;
}

/** The id of a row's latest tick or untick that Undo has not taken back. */
function latestEvent(db: Db, rfp_id: string, requirement_id: string): string | null {
  const events = withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, CHECKED_EVENT), eq(workflow_events.related_object_id, requirement_id)))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  );
  return events.at(-1)?.event_id ?? null;
}

type Row = Pick<typeof requirements.$inferSelect, "requirement_id" | "rfp_id" | "source_label" | "ordinal">;

/** One row ticked or unticked, as its event; `reversing` marks Undo's own change. */
export function setChecked(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, r: Row, checked: boolean, reversing: Record<string, unknown> | null = null) {
  appendEvent(db, principal, {
    rfp_id: r.rfp_id,
    event_type: CHECKED_EVENT,
    previous_state: checked ? null : "checked",
    new_state: checked ? "checked" : null,
    reason: reversing ? UNDID : null,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { source_label: r.source_label, ...(reversing ?? {}) },
  });
}

/** A tick or untick goes back while nobody has changed that row's tick since. */
const reverseChecked: Reverser = (db, e: WorkflowEventRow, by) => {
  const r = e.related_object_id ? db.select().from(requirements).where(eq(requirements.requirement_id, e.related_object_id)).get() : undefined;
  const name = r ? (r.source_label ?? `#${r.ordinal + 1}`) : String((e.metadata as { source_label?: unknown } | null)?.source_label ?? "That row");
  if (!r) return { ok: false, why: `${name} is no longer on the list, so there is nothing to put back.` };
  // Only the row's latest tick or untick goes back: an untick and a new tick since look the same as the tick, so the
  // state alone cannot tell. A tick builds on nothing else, so one that stays never stops Undo for the other rows.
  if (latestEvent(db, r.rfp_id, r.requirement_id) !== e.event_id) return { ok: false, why: `Someone changed the tick on ${name} since, so it stays as it is now.`, alone: true };
  setChecked(db, by.principal, r, e.new_state !== "checked", reverses(e, by));
  return { ok: true };
};

export const CHECKED_REVERSERS = { [CHECKED_EVENT]: reverseChecked } satisfies Record<string, Reverser>;
