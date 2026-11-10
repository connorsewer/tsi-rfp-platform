import { and, asc, eq, isNotNull, or, sql } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";

/**
 * D-452. The rows a person joined (`joinRows`, and `joinWithNext`, which records `joined` as one id) that stand joined now: the join was not
 * taken back by Undo (`unjoinRows`), and the row was not split since (`splitRow`). A person's edit of
 * the joined words after the join keeps it joined. Only these rows print line by line in the branded
 * proposal; a line break in any other row's words (a table, a passage the reader kept on several lines)
 * prints as it always has.
 */
export function joinedRows(db: Db, rfp_id: string): Set<string> {
  const events = db
    .select({ event_id: workflow_events.event_id, related_object_id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), or(eq(workflow_events.event_type, "requirement.edited"), isNotNull(sql`json_extract(${workflow_events.metadata}, '$.reverses')`))))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const out = new Set<string>();
  for (const e of withoutReversed(events)) {
    const m = (e.metadata ?? {}) as { joined?: unknown; split_into?: unknown; reverses?: unknown };
    if (!e.related_object_id || m.reverses) continue;
    // Join rows records the ids it took in as a list; Join with next records the one row as a string.
    if ((Array.isArray(m.joined) && m.joined.length) || (typeof m.joined === "string" && m.joined)) out.add(e.related_object_id);
    else if (typeof m.split_into === "string") out.delete(e.related_object_id);
  }
  return out;
}
