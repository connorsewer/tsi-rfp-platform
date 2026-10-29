import { and, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { insight_tables } from "@/lib/domain/schema";
import { keptEvent, removedEvent, TABLES_MAX } from "./kept";

/**
 * D-217: Undo this turn for a table Ask kept on the person's Insights, or took off. The table is
 * the person's own and nobody else's, so the reverse puts back exactly what the event changed: a
 * kept table comes off while it's still there, and a removed one goes back as it was while
 * Insights has room and the same table isn't back already.
 */
type Snapshot = Parameters<typeof keptEvent>[0];
const STAYS_GONE = "That table is already off your Insights.";

const rowOf = (db: Db, table_id: string) => db.select().from(insight_tables).where(eq(insight_tables.table_id, table_id)).get();

const reverseKept: Reverser = (db, e, by) => {
  const table_id = e.related_object_id;
  const row = table_id ? rowOf(db, table_id) : undefined;
  if (!row || row.actor_id !== by.principal.actor_id) return { ok: false, why: STAYS_GONE };
  db.delete(insight_tables).where(and(eq(insight_tables.table_id, row.table_id), eq(insight_tables.actor_id, row.actor_id))).run();
  appendEvent(db, by.principal, removedEvent(row, reverses(e, by)));
  return { ok: true };
};

const reverseRemoved: Reverser = (db, e, by) => {
  const row = (e.metadata as { row?: Snapshot } | null)?.row;
  if (!row || row.actor_id !== by.principal.actor_id) return { ok: false, why: "That table cannot be put back." };
  if (rowOf(db, row.table_id)) return { ok: false, why: "That table is already back on your Insights." };
  const kept = db.select({ id: insight_tables.table_id }).from(insight_tables).where(eq(insight_tables.actor_id, row.actor_id)).all().length;
  if (kept >= TABLES_MAX) return { ok: false, why: `Insights already holds ${TABLES_MAX} of your tables. Remove one, then add this one again.` };
  db.insert(insight_tables).values(row).run();
  appendEvent(db, by.principal, keptEvent(row, reverses(e, by)));
  return { ok: true };
};

/** Each Insights table event Undo this turn can reverse, by type. */
export const INSIGHT_REVERSERS = {
  "insight_table.kept": reverseKept,
  "insight_table.removed": reverseRemoved,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;

