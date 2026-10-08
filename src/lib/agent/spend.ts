import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { agent_keys, ai_runs, workflow_events } from "@/lib/domain/schema";

/**
 * An agent's own daily cap, on top of the site's limits (spend.ts in the gateway). Every model
 * call an agent causes is charged to `agent.<name>` (D-182: `ai_runs.spend_owner`), so its spend
 * is the sum of its runs since midnight UTC. Its correlation ids still start `agent.<name>:`, for
 * the record, but nothing counts by them.
 */
export const correlationPrefix = (name: string) => `agent.${name}:`;

/** Who an agent's model calls are charged to. */
export const agentOwner = (name: string) => `agent.${name}`;

/**
 * D-113. Every name a key has gone by, its current one first. A renamed key keeps its day's
 * spend, so a new name never resets the cap. A name with no key (the local agent) is itself.
 */
export function keyNames(db: Db, name: string): string[] {
  const key = db.select({ key_id: agent_keys.key_id }).from(agent_keys).where(eq(agent_keys.name, name)).get();
  if (!key) return [name];
  const renames = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "agent_key.changed"), eq(workflow_events.related_object_id, key.key_id)))
    .all();
  const former = renames.map((e) => (e.metadata as { changes?: { name?: { from?: unknown } } }).changes?.name?.from).filter((n): n is string => typeof n === "string");
  return [...new Set([name, ...former])];
}

export function agentSpendToday(db: Db, name: string, now = new Date()): number {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const names = keyNames(db, name);
  const row = db
    .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(inArray(ai_runs.spend_owner, names.map(agentOwner)), gte(ai_runs.generated_at, midnight)))
    .get();
  return Number(row?.usd ?? 0);
}

export class AgentCapError extends Error {}

export function ensureAgentBudget(db: Db, name: string, cap_usd: number): void {
  const spent = agentSpendToday(db, name);
  if (spent >= cap_usd) {
    throw new AgentCapError(`Agent ${name} has spent $${spent.toFixed(2)} of its $${cap_usd.toFixed(2)} daily cap. It resets at midnight UTC.`);
  }
}
