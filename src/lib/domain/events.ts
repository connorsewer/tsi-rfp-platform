import { workflow_events } from "./schema";
import { currentCharge } from "./charge";
import type { Db } from "./db";
import type { Via } from "./enums";
import type { Tx } from "./tx";

/**
 * The one writer for the record (AGENTS.md rule 6: append-only, never updated or deleted).
 * Every act, agent and job writes its event here, so what every row carries is decided once:
 * who acted (`actor_type`, `actor_id`), which act it belongs to (`correlation_id`) and how the act
 * arrived, `via` in the metadata (WO-ask: a stored field, never a prefix on the correlation id).
 * An event written inside an act takes its `via` from the act (`./charge`) unless it names one.
 * `events.test.ts` guards that nothing else inserts a row.
 */
export type WorkflowEventRow = typeof workflow_events.$inferSelect;

export interface WorkflowEventInput extends Omit<typeof workflow_events.$inferInsert, "sequence"> {
  /** How the act arrived (D-181, WO-ask step 0b). Stored in the metadata; inside an act, the act's own. */
  via?: Via;
}

/** The metadata as stored: the event's own, with `via` when the act it belongs to has one. */
function withVia(metadata: Record<string, unknown> | null | undefined, via: Via | undefined): Record<string, unknown> {
  const how = via ?? currentCharge().via;
  return how ? { ...(metadata ?? {}), via: how } : (metadata ?? {});
}

/** Appends one event and returns the row as written (its sequence, id and time). */
export function recordEvent(db: Db | Tx, input: WorkflowEventInput): WorkflowEventRow {
  const { via, metadata, ...rest } = input;
  return db
    .insert(workflow_events)
    .values({ ...rest, metadata: withVia(metadata, via) })
    .returning()
    .get();
}

/** Appends several events in one statement, in order. */
export function recordEvents(db: Db | Tx, inputs: WorkflowEventInput[]): WorkflowEventRow[] {
  if (inputs.length === 0) return [];
  return db
    .insert(workflow_events)
    .values(inputs.map(({ via, metadata, ...rest }) => ({ ...rest, metadata: withVia(metadata, via) })))
    .returning()
    .all();
}
