import { and, asc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";

/** The lines a row's words show, as the branded proposal would print them: a browser's "\r\n" is one break, and empty lines go. */
export function lineCount(text: unknown): number {
  return typeof text === "string" ? text.split(/\r?\n/).filter((l) => l.trim()).length : 0;
}

/**
 * The rows whose lines a person set, which print line by line in the branded proposal. A line break in any other
 * row's words (a table, a passage the reader kept on several lines) prints as it always has.
 * - D-452: a row a person joined (`joinRows`, and `joinWithNext`, which records `joined` as one id), until Undo takes
 *   the join back (`unjoinRows`) or the row is split again (`splitRow`).
 * - D-594: a row whose words a person edited into a different number of lines (a line break typed or taken out), and
 *   a question a person typed in with a line break (`addRequirement`). An edit that leaves the lines as they were
 *   (a word fixed) changes nothing, so a row the reader kept on several lines still prints as before.
 * A later edit that keeps the lines keeps the row as it is; Undo of the edit that set them takes it back.
 */
export function linedRows(db: Db, rfp_id: string): Set<string> {
  const events = db
    .select({ event_id: workflow_events.event_id, event_type: workflow_events.event_type, actor_type: workflow_events.actor_type, related_object_id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), or(inArray(workflow_events.event_type, ["requirement.edited", "requirement.added"]), isNotNull(sql`json_extract(${workflow_events.metadata}, '$.reverses')`))))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const out = new Set<string>();
  for (const e of withoutReversed(events)) {
    const m = (e.metadata ?? {}) as {
      joined?: unknown;
      split_into?: unknown;
      split_from?: unknown;
      passage_id?: unknown;
      restored?: unknown;
      reverses?: unknown;
      text?: unknown;
      changed?: unknown;
      before?: { requirement_text?: unknown };
      after?: { requirement_text?: unknown };
    };
    const row = e.related_object_id;
    if (!row || m.reverses) continue;
    if (e.event_type === "requirement.added") {
      // Only words a person typed: a split's second half, a row added from the RFP's own passage, and a row put back
      // (Put back's `restored` re-adds the words the row had) keep the lines they had.
      if (e.actor_type === "user" && m.split_from === undefined && m.passage_id === undefined && m.restored === undefined && lineCount(m.text) > 1) out.add(row);
      continue;
    }
    // Join rows records the ids it took in as a list; Join with next records the one row as a string.
    if ((Array.isArray(m.joined) && m.joined.length) || (typeof m.joined === "string" && m.joined)) out.add(row);
    else if (typeof m.split_into === "string") out.delete(row);
    // The rule is a person set the lines: an edit by Signet's own work does not.
    else if (e.actor_type === "user" && Array.isArray(m.changed) && m.changed.includes("requirement_text")) {
      const lines = lineCount(m.after?.requirement_text);
      if (lines === lineCount(m.before?.requirement_text)) continue;
      if (lines > 1) out.add(row);
      else out.delete(row);
    }
  }
  return out;
}
