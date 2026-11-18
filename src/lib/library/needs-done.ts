import { and, gte, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { tsiDay } from "@/lib/time/days";
import { startOfDayIn, TSI_ZONE } from "@/lib/time/zone";
import { libraryNeeds, NEED_REASONS, type NeedItem, type NeedReason } from "./needs";

/**
 * D-548. "Done this week" on a person's library list, read from the event log: nothing is stored.
 * Each reason lists the events that settle it. An item counts when the person wrote one of them
 * on it since Monday 00:00 on TSI's clock and the item is no longer on anyone's list. So an Undo,
 * which puts the item back, takes it off "done" with no undo bookkeeping here, and "Open", which
 * writes nothing, counts as nothing.
 */
export const DONE_EVENTS: Record<NeedReason, readonly WorkflowEventType[]> = {
  // A trust decision on an expert's verdict writes the same event as any approval; the reason is which item it settled.
  expert_verdict: ["content.trust_status_changed"],
  // A changed value confirms the fact too (changeFactValue confirms through upsertSteward).
  fact_due: ["fact.confirmed", "fact.value_changed", "fact.value_kept"],
  cleanup: ["content.trust_status_changed", "content.edited"],
  recheck: ["content.rechecked", "content.trust_status_changed"],
  review_needed: ["content.trust_status_changed"],
  sent_before: ["content.trust_status_changed"],
};

/** Choosing an owner settles an item that waited on nobody. */
const OWNER_EVENTS: readonly WorkflowEventType[] = ["content.owner_assigned", "fact.owner_set"];

const ALL_EVENTS = [...new Set([...NEED_REASONS.flatMap((r) => DONE_EVENTS[r]), ...OWNER_EVENTS])];

/** Monday 00:00 of this week on TSI's clock. */
export function weekStart(now: Date): Date {
  const day = tsiDay(now);
  const back = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return startOfDayIn(now, TSI_ZONE, -back);
}

const keyOf = (type: string, id: string) => (type === "fact" ? `fact:${id}` : `entry:${id}`);

/** How many library items these ids (a person's actor id and People row) settled this week. */
export function doneThisWeek(db: Db, ids: readonly string[], now: Date = new Date(), open: readonly NeedItem[] = libraryNeeds(db, now)): number {
  if (!ids.length) return 0;
  const still = new Set(open.map((i) => i.key));
  const rows = db
    .select({ type: workflow_events.related_object_type, id: workflow_events.related_object_id })
    .from(workflow_events)
    .where(and(inArray(workflow_events.actor_id, [...ids]), inArray(workflow_events.event_type, ALL_EVENTS), gte(workflow_events.event_at, weekStart(now).toISOString())))
    .all();
  const done = new Set(rows.filter((r) => (r.type === "fact" || r.type === "content_item") && r.id).map((r) => keyOf(r.type!, r.id!)));
  return [...done].filter((k) => !still.has(k)).length;
}
