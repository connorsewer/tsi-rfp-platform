import { workflow_events } from "./schema";
import { chainHead, eventHash, type Hashable } from "./event-chain";
import { currentCharge } from "./charge";
import type { Db } from "./db";
import type { Via } from "./enums";
import type { Tx } from "./tx";

/**
 * The one writer for the record (AGENTS.md rule 6: append-only, never updated or deleted).
 * Every act, agent and job writes its event here, so what every row carries is decided once:
 * who acted (`actor_type`, `actor_id`), which act it belongs to (`correlation_id`) and how the act
 * arrived, `via` in the metadata (WO-ask: a stored field, never a prefix on the correlation id).
 * An event written inside an act takes its `via` from the act (`./charge`) unless it names one, and
 * an act Ask ran adds its `turn_id`, `marked` when the conversation read text from outside TSI, and
 * the tool call it ran for (`call`), so a Retry finds what a step it lost did (S2d). An always-human
 * act pressed on Ask's card adds where its reason came from (`rationale_from`, WO-ask step 3).
 * `events.test.ts` guards that nothing else inserts a row.
 */
export type WorkflowEventRow = typeof workflow_events.$inferSelect;

export interface WorkflowEventInput extends Omit<typeof workflow_events.$inferInsert, "sequence"> {
  /** How the act arrived (D-181, WO-ask step 0b). Stored in the metadata; inside an act, the act's own. */
  via?: Via;
}

/**
 * The metadata as stored: the event's own, with `via` when the act it belongs to has one, and, for an
 * act Ask ran, its turn, whether the conversation was marked (WO-ask step 2) and its tool call (S2d).
 */
function withVia(metadata: Record<string, unknown> | null | undefined, via: Via | undefined): Record<string, unknown> {
  const charge = currentCharge();
  const how = via ?? charge.via;
  if (!how && !charge.turn_id && !charge.for) return metadata ?? {};
  return {
    ...(metadata ?? {}),
    ...(how ? { via: how } : {}),
    ...(charge.for ? { on_behalf_of: charge.for } : {}),
    ...(charge.turn_id ? { turn_id: charge.turn_id } : {}),
    ...(charge.marked ? { marked: true } : {}),
    ...(charge.turn_id && charge.call ? { call: { id: charge.call.id, act: charge.call.act } } : {}),
    ...(charge.rationale_from ? { rationale_from: charge.rationale_from } : {}),
    ...(charge.wording ? { wording: { card: charge.wording.card, source: charge.wording.source, edited: [...charge.wording.edited] } } : {}),
  };
}

/**
 * G-10a. Each row as it will be stored: its sequence, id and time fixed here rather than by the
 * database, so its hash (over the one before it) is written in the same insert.
 */
function chained(db: Db | Tx, inputs: WorkflowEventInput[]) {
  let { next, prev } = chainHead(db);
  return inputs.map(({ via, metadata, ...rest }) => {
    const row = {
      ...rest,
      // An outside agent is an integration whoever writes its event (AGENTS.md, D-189): never a Person in Activity.
      actor_type: rest.actor_id.startsWith("agent.") ? ("integration" as const) : rest.actor_type,
      sequence: next++,
      event_id: rest.event_id ?? crypto.randomUUID(),
      event_at: rest.event_at ?? new Date().toISOString(),
      metadata: withVia(metadata, via),
    };
    const hash = eventHash(prev, row as Hashable);
    const out = { ...row, prev_hash: prev, hash };
    prev = hash;
    return out;
  });
}

/** Appends one event and returns the row as written (its sequence, id and time). */
export function recordEvent(db: Db | Tx, input: WorkflowEventInput): WorkflowEventRow {
  return db.insert(workflow_events).values(chained(db, [input])[0]).returning().get();
}

/** Appends several events in one statement, in order. */
export function recordEvents(db: Db | Tx, inputs: WorkflowEventInput[]): WorkflowEventRow[] {
  if (inputs.length === 0) return [];
  return db.insert(workflow_events).values(chained(db, inputs)).returning().all();
}
