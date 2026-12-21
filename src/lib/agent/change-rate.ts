import { and, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { jobs, proposed_changes, workflow_events } from "@/lib/domain/schema";
import { MAX_AGENT_CHANGES_PER_HOUR } from "./key-limits";
import { AgentCapError, agentOwner, correlationPrefix, keyNames } from "./spend";

/**
 * D-568 step B. A key's cap on calls that change records: at most MAX_AGENT_CHANGES_PER_HOUR in
 * any hour, so a looping agent stops before it does damage that would take hundreds of undo_calls.
 *
 * A call counts once when its unit (the call id the charge puts on everything it writes, D-568 step C)
 * is on any of: an event, an answer-words proposal (a card is not one: `action` is null), or a
 * background run it started, finished or not. The run's row is written when the call starts, so a
 * fast loop of calls whose drafts land later is counted at once. Read from the tables, so it holds
 * across restarts and instances. Every name the key has gone by counts (D-113), so a rename never
 * resets it. Reads, dry runs, refusals and cards write nothing under a unit, so they never count;
 * undo_call's own events carry no unit, and it is never checked. Two calls that start at the same
 * moment can both pass at one under the cap; the per-minute call rate bounds that, so the cap is
 * close, not exact. The job count scans the hour's jobs: add an index on jobs.created_at if they grow.
 */

const HOUR_MS = 60 * 60 * 1000;

/** The upper bound of a text range that holds every string starting with `prefix`, so an index serves the prefix match. */
const prefixEnd = (prefix: string) => `${prefix}￿`;

/** The calls that changed something in the hour before `now`, each with the first time it wrote, for these names. */
export function changingCalls(db: Db, name: string, now = new Date()): Map<string, string> {
  const since = new Date(now.getTime() - HOUR_MS).toISOString();
  const names = keyNames(db, name);
  const calls = new Map<string, string>();
  const add = (unit: unknown, at: string) => {
    if (typeof unit !== "string" || !names.some((n) => unit.startsWith(correlationPrefix(n)))) return;
    const first = calls.get(unit);
    if (!first || at < first) calls.set(unit, at);
  };

  const eventUnit = sql<string>`json_extract(${workflow_events.metadata}, '$.turn_id')`;
  for (const r of db
    .select({ unit: eventUnit, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(inArray(workflow_events.actor_id, names.map(agentOwner)), gte(workflow_events.event_at, since)))
    .all())
    add(r.unit, r.at);

  for (const n of names) {
    const prefix = correlationPrefix(n);
    for (const r of db
      .select({ unit: proposed_changes.batch_id, at: proposed_changes.created_at })
      .from(proposed_changes)
      .where(and(gte(proposed_changes.batch_id, prefix), lt(proposed_changes.batch_id, prefixEnd(prefix)), isNull(proposed_changes.action), gte(proposed_changes.created_at, since)))
      .all())
      add(r.unit, r.at);
  }

  const jobUnit = sql<string>`json_extract(${jobs.payload}, '$.turn_id')`;
  for (const r of db.select({ unit: jobUnit, at: jobs.created_at }).from(jobs).where(gte(jobs.created_at, since)).all()) add(r.unit, r.at);

  return calls;
}

/** Refuses a changing call once the key has made its hour's worth, saying when it can change records again. */
export function ensureAgentChangeRate(db: Db, name: string, now = new Date()): void {
  const calls = changingCalls(db, name, now);
  if (calls.size < MAX_AGENT_CHANGES_PER_HOUR) return;
  const oldest = [...calls.values()].sort()[0];
  const again = new Date(new Date(oldest).getTime() + HOUR_MS).toISOString().slice(11, 16);
  throw new AgentCapError(
    `Agent ${name} has changed records in ${calls.size} calls in the last hour, its limit of ${MAX_AGENT_CHANGES_PER_HOUR}. It can change records again at ${again} UTC. Reads, dry runs and undo_call still work.`,
  );
}
