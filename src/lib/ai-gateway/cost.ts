import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";

/** Cost telemetry (work order item 7). Used by the settings page and the business case. */
export async function costForRfp(rfpId: string, db: Db = getDb()): Promise<{ total_usd: number; run_count: number }> {
  const row = await db
    .select({ total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)`, run_count: sql<number>`count(*)` })
    .from(ai_runs)
    .where(eq(ai_runs.rfp_id, rfpId))
    .get();
  return { total_usd: row?.total ?? 0, run_count: row?.run_count ?? 0 };
}

/** Spend per provider. TypeSafe judge runs are their own line (A-04): the row's provider is the fast tier's. */
export async function costByProvider(db: Db = getDb()): Promise<Record<string, number>> {
  const key = sql<string>`case when ${ai_runs.judge_adapter} = 'typesafe' then 'typesafe' else ${ai_runs.provider} end`;
  const rows = await db
    .select({ provider: key, total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .groupBy(key)
    .all();
  return Object.fromEntries(rows.map((r) => [r.provider, r.total]));
}
