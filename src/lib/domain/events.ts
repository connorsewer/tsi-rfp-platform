import { workflow_events } from "./schema";
import type { Db } from "./db";
import type { Tx } from "./tx";

/**
 * The one writer for the record (AGENTS.md rule 6: append-only, never updated or deleted).
 * Every act, agent and job writes its event here, so what every row carries is decided once:
 * who acted (`actor_type`, `actor_id`), which act it belongs to (`correlation_id`) and, when a
 * person took the act through Ask, `via` in the metadata (WO-ask: a stored field, never a prefix
 * on the correlation id). `events.test.ts` guards that nothing else inserts a row.
 */
export type WorkflowEventRow = typeof workflow_events.$inferSelect;

export interface WorkflowEventInput extends Omit<typeof workflow_events.$inferInsert, "sequence"> {
  /** How the person took the act, when not on the page itself: "ask" (D-181). Stored in the metadata. */
  via?: "ask";
}

/** Appends one event and returns the row as written (its sequence, id and time). */
export function recordEvent(db: Db | Tx, input: WorkflowEventInput): WorkflowEventRow {
  const { via, metadata, ...rest } = input;
  return db
    .insert(workflow_events)
    .values({ ...rest, metadata: via ? { ...(metadata ?? {}), via } : (metadata ?? {}) })
    .returning()
    .get();
}

/** Appends several events in one statement, in order. */
export function recordEvents(db: Db | Tx, inputs: WorkflowEventInput[]): WorkflowEventRow[] {
  if (inputs.length === 0) return [];
  return db
    .insert(workflow_events)
    .values(inputs.map(({ via, metadata, ...rest }) => ({ ...rest, metadata: via ? { ...(metadata ?? {}), via } : (metadata ?? {}) })))
    .returning()
    .all();
}
