import { and, gte, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, workflow_events } from "@/lib/domain/schema";
import { DEFAULT_REVIEW_DAYS } from "@/lib/facts/terms";
import { factCycle, factDueAt, isNever } from "./keeping-terms";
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
  fact_due: ["fact.confirmed", "fact.value_changed"],
  cleanup: ["content.trust_status_changed"],
  recheck: ["content.rechecked", "content.trust_status_changed"],
  review_needed: ["content.trust_status_changed"],
  sent_before: ["content.trust_status_changed"],
};

/** Naming an expert or a writer (D-554) settles an item that waited on nobody. */
const OWNER_EVENTS: readonly WorkflowEventType[] = ["content.owner_assigned", "fact.owner_set", "content.writer_assigned", "fact.writer_set"];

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

type Row = { type: string | null; id: string | null; event: string; previous: string | null; next: string | null; metadata: unknown; at: string };

/** When a fact's check fell due: its last check (the one the event replaced, else its as-of date) plus its cycle. Null: it was never dated, so due. */
type FactDue = (fact_id: string, previous_confirmed_at: string | null) => number | null;

function factDueReader(db: Db): FactDue {
  const asOf = new Map(db.select({ id: facts_registry.fact_id, as_of: facts_registry.as_of }).from(facts_registry).all().map((f) => [f.id, f.as_of] as const));
  const every = new Map(db.select({ id: fact_stewardship.fact_id, review_every_days: fact_stewardship.review_every_days, valid_through: fact_stewardship.valid_through }).from(fact_stewardship).all().map((s) => [s.id, s] as const));
  return (fact_id, previous) => {
    // D-554: the one due-date sum every Library item uses.
    const checked = previous ?? asOf.get(fact_id) ?? null;
    const kept = every.get(fact_id);
    const cycle = factCycle(kept, DEFAULT_REVIEW_DAYS);
    // D-576: a fact on Never that was checked once never falls due again, so confirming it is routine; D-640: unless it has a last day.
    if (isNever(cycle) && checked && !kept?.valid_through) return Number.POSITIVE_INFINITY;
    const due = factDueAt(checked, cycle, kept?.valid_through);
    return due === null ? null : Date.parse(due);
  };
}

/**
 * Whether the event settled something that was waiting on a person, so routine library work does not count:
 * a trust change out of a waiting state or an approval again, an owner chosen where there was none.
 */
function settles(r: Row, factDue: FactDue): boolean {
  if (r.event === "content.trust_status_changed") return (!!r.previous && WAITING_TRUST.has(r.previous)) || r.previous === r.next;
  if (r.event === "content.owner_assigned") return !r.previous;
  // An expert named where there was none; a cycle change (Never included, D-576) names nobody.
  if (r.event === "fact.owner_set") {
    const m = r.metadata as { owner_id?: string | null; previous_owner_id?: string | null } | null;
    return !m?.previous_owner_id && !!m?.owner_id;
  }
  if (r.event === "content.writer_assigned") return !r.previous;
  if (r.event === "fact.writer_set") return !(r.metadata as { previous_writer_id?: string | null } | null)?.previous_writer_id;
  if (r.event === "fact.confirmed" || r.event === "fact.value_changed") {
    // Only a fact that was due when it was confirmed: confirming a current fact is routine.
    const due = factDue(r.id!, (r.metadata as { previous_confirmed_at?: string | null } | null)?.previous_confirmed_at ?? null);
    return due === null || due <= Date.parse(r.at);
  }
  return true;
}

/** How many library items these ids (a person's actor id and People row) settled this week. */
export function doneThisWeek(db: Db, ids: readonly string[], now: Date = new Date(), open: readonly NeedItem[] = libraryNeeds(db, now)): number {
  if (!ids.length) return 0;
  const still = new Set(open.map((i) => i.key));
  const rows = db
    .select({ type: workflow_events.related_object_type, id: workflow_events.related_object_id, event: workflow_events.event_type, previous: workflow_events.previous_state, next: workflow_events.new_state, metadata: workflow_events.metadata, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(inArray(workflow_events.actor_id, [...ids]), inArray(workflow_events.event_type, ALL_EVENTS), gte(workflow_events.event_at, weekStart(now).toISOString())))
    .all();
  const factDue = factDueReader(db);
  const done = new Set(rows.filter((r) => (r.type === "fact" || r.type === "content_item") && r.id && settles(r, factDue)).map((r) => keyOf(r.type!, r.id!)));
  return [...done].filter((k) => !still.has(k)).length;
}
