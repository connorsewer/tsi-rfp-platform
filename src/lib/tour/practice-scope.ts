import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "@/lib/domain/db";

/**
 * D-132. Practice RFPs stay out of every shared view: other people's lists and Today, Insights,
 * outcomes, the CRM and intake matchers, the library's usage and learning, retrieval, evals and
 * agents. Only the person who made one sees it, in their own RFPs, Today and ⌘K.
 */

/** Every practice RFP ever made, retired ones too. */
export function practiceIds(db: Db): Set<string> {
  return new Set(db.all<{ id: string }>(sql`select rfp_id as id from practice_rfps`).map((r) => r.id));
}

/** The practice RFPs this person must not see: everyone else's, and their own retired ones. */
export function hiddenPractice(db: Db, actorIds: string | readonly string[] | null): Set<string> {
  const mine: readonly string[] = actorIds === null ? [] : typeof actorIds === "string" ? [actorIds] : actorIds;
  const rows = db.all<{ id: string; actor: string; retired: string | null }>(sql`select rfp_id as id, actor_id as actor, retired_at as retired from practice_rfps`);
  return new Set(rows.filter((r) => r.retired || !mine.includes(r.actor)).map((r) => r.id));
}

/** A WHERE clause that leaves practice RFPs out, for SQL over a column holding an RFP id. */
export function notPractice(column: SQLiteColumn | SQL): SQL {
  return sql`${column} not in (select rfp_id from practice_rfps)`;
}

/** The same, for raw SQL strings that alias a table: `notPracticeRaw("r.rfp_id")`. */
export const notPracticeRaw = (column: string) => `${column} not in (select rfp_id from practice_rfps)`;
