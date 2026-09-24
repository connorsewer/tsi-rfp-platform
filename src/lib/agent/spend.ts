import { and, gte, like, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";

/**
 * An agent's own daily cap, on top of the site's provider ceiling (spend.ts in the gateway).
 * Every model call an agent causes carries a correlation id starting `agent.<name>:`, so its
 * spend is the sum of those runs since midnight UTC.
 */
export const correlationPrefix = (name: string) => `agent.${name}:`;

export function agentSpendToday(db: Db, name: string, now = new Date()): number {
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const row = db
    .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(like(ai_runs.correlation_id, `${correlationPrefix(name)}%`), gte(ai_runs.generated_at, midnight)))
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
