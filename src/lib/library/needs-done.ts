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
  cleanup: ["content.trust_status_changed"],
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

/** Trust states an entry waits in for a person. Approving one out of them, or approving an approved entry again (a recheck), settles it. */
const WAITING_TRUST = new Set(["review_needed", "imported_unreviewed", "stale"]);

type Row = { type: string | null; event: string; previous: string | null; next: string | null; metadata: unknown };

/**
 * Whether the event settled something that was waiting on a person, so routine library work does not count:
 * a trust change out of a waiting state or an approval again, an owner chosen where there was none.
 */
function settles(r: Row): boolean {
  if (r.event === "content.trust_status_changed") return (!!r.previous && WAITING_TRUST.has(r.previous)) || r.previous === r.next;
  if (r.event === "content.owner_assigned") return !r.previous;
  if (r.event === "fact.owner_set") return !(r.metadata as { previous_owner_id?: string | null } | null)?.previous_owner_id;
  return true;
}

/** How many library items these ids (a person's actor id and People row) settled this week. */
export function doneThisWeek(db: Db, ids: readonly string[], now: Date = new Date(), open: readonly NeedItem[] = libraryNeeds(db, now)): number {
  if (!ids.length) return 0;
  const still = new Set(open.map((i) => i.key));
  const rows = db
    .select({ type: workflow_events.related_object_type, id: workflow_events.related_object_id, event: workflow_events.event_type, previous: workflow_events.previous_state, next: workflow_events.new_state, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(inArray(workflow_events.actor_id, [...ids]), inArray(workflow_events.event_type, ALL_EVENTS), gte(workflow_events.event_at, weekStart(now).toISOString())))
    .all();
  const done = new Set(rows.filter((r) => (r.type === "fact" || r.type === "content_item") && r.id && settles(r)).map((r) => keyOf(r.type!, r.id!)));
  return [...done].filter((k) => !still.has(k)).length;
}
