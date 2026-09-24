import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";

/**
 * The answer versions Run checks has read (D-048). An edit writes a new version with no flags,
 * so "no flags" alone can mean "never checked": nothing may call such a version clean.
 */
export function checkedVersions(db: Db, responseItemIds: string[]): Set<string> {
  if (responseItemIds.length === 0) return new Set();
  const rows = db
    .select({ id: workflow_events.related_object_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.governance_checked"), inArray(workflow_events.related_object_id, responseItemIds)))
    .all();
  return new Set(rows.map((r) => r.id).filter((id): id is string => !!id));
}
