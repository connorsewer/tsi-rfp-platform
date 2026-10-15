import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { getSpendWindowStart } from "@/lib/ai-gateway/settings";
import { allowanceFor, allowancePeriod, personResetsAt, personWindowStart, type AllowancePeriod } from "@/lib/ai-gateway/spend";
import type { Db } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";

/**
 * The spend hover and `spend_mine`. AI spend, not Ask spend: the allowance
 * counts everything the person starts, Draft all included (D-182). A writer's or viewer's week runs from Monday
 * 00:00 TSI time (D-158), a super admin's day from midnight on the team's clock (D-207), or from a later reset; a turn is counted by its correlation id.
 */

const round = (usd: number) => Math.round(usd * 10_000) / 10_000;

/** What counts toward spend: not a call the ceiling refused, and not Typesafe's judge, which has its own budget. */
const counted = (where: SQL | undefined) => and(where, ne(ai_runs.status, "refused_ceiling"), sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`);

export interface MySpend {
  since: string;
  /** When the allowance starts again: midnight for a day allowance, next Monday 00:00 TSI time for a week's. */
  resets_at: string;
  /** How long the allowance lasts: a super admin's is a day (D-207), everyone else's a week. */
  period: AllowancePeriod;
  /** What the person has spent in that period; the name predates the daily allowance. */
  this_week_usd: number;
  allowance_usd: number;
}

export async function spendOf(db: Db, actor_id: string, now: Date = new Date()): Promise<MySpend> {
  const period = allowancePeriod(db, actor_id);
  const since = personWindowStart(await getSpendWindowStart(db), period, now);
  const week =
    db
      .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
      .from(ai_runs)
      .where(counted(and(eq(ai_runs.spend_owner, actor_id), sql`${ai_runs.generated_at} >= ${since}`)))
      .get()?.usd ?? 0;
  return { since, resets_at: personResetsAt(period, now), period, this_week_usd: round(week), allowance_usd: allowanceFor(db, actor_id) };
}

/**
 * D-182: whether a person's week is used up, read before a background run they
 * start is queued, so a run that could only stop at its first model call is refused up front.
 */
export async function allowanceUsedUp(db: Db, actor_id: string, now: Date = new Date()): Promise<boolean> {
  const mine = await spendOf(db, actor_id, now);
  return mine.this_week_usd >= mine.allowance_usd;
}

/**
 * What a turn's acts have spent on model calls of their own (the drafter `answer_revise` runs),
 * apart from the turn's own steps (`own_task`): runs charged under the turn's id by another task.
 */
export function actSpend(db: Db, turn_id: string, own_task: string): number {
  const usd =
    db
      .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
      .from(ai_runs)
      .where(counted(and(eq(ai_runs.correlation_id, turn_id), ne(ai_runs.task_id, own_task))))
      .get()?.usd ?? 0;
  return round(usd);
}

/** What each turn has spent so far, by turn id. */
export function turnSpend(db: Db, turn_ids: readonly string[]): Map<string, number> {
  if (!turn_ids.length) return new Map();
  const rows = db
    .select({ turn: ai_runs.correlation_id, usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(counted(inArray(ai_runs.correlation_id, [...turn_ids])))
    .groupBy(ai_runs.correlation_id)
    .all();
  return new Map(rows.map((r) => [r.turn, round(r.usd)] as const));
}
