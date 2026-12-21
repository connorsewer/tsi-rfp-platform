import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { NEVER } from "./keeping-terms";

/** D-576. Who chose Never for an item, and when. */
export interface NeverSet {
  by: string;
  at: string;
}

/**
 * The latest act that changed the item's cycle, when it set Never: a person's choice, so the page can say whose.
 * An act that kept the cycle (an expert change) is not the choice. An Undo that put Never back counts as the act
 * that set it, since it is the latest change. Null when the item is not on Never by a recorded act.
 */
export function neverSetOf(db: Db, ref: { kind: "entry" | "fact"; id: string }): NeverSet | null {
  const changed =
    ref.kind === "fact"
      ? and(
          eq(workflow_events.event_type, "fact.owner_set"),
          sql`json_extract(${workflow_events.metadata}, '$.review_every_days') IS NOT json_extract(${workflow_events.metadata}, '$.previous_review_every_days')`,
        )
      : and(eq(workflow_events.event_type, "content.review_cadence_set"), sql`${workflow_events.new_state} IS NOT ${workflow_events.previous_state}`);
  const last = db
    .select({ by: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata, new_state: workflow_events.new_state })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, ref.id), changed))
    .orderBy(desc(workflow_events.sequence))
    .limit(1)
    .get();
  if (!last) return null;
  const never = ref.kind === "fact" ? (last.metadata as { review_every_days?: unknown } | null)?.review_every_days === null : last.new_state === NEVER;
  return never && last.by ? { by: last.by, at: last.at } : null;
}
