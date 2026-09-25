import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "@/lib/domain/db";

/**
 * D-145. An RFP closed as a duplicate (by hand, or by the CRM import following the worked copy) is
 * the same bid entered twice. It stays out of every count and every source the AI learns from, the
 * way a practice RFP does: Insights, the library's usage and Inbox, and search's ranking prior.
 * It is a duplicate while it sits in cancelled_closed and the move that put it there said so.
 */
const DUPLICATE_IDS = `select r.rfp_id from rfp_opportunities r
  where r.lifecycle_state = 'cancelled_closed'
    and (select json_extract(e.metadata, '$.close_reason') from workflow_events e
         where e.rfp_id = r.rfp_id and e.event_type = 'rfp.state_changed'
         order by e.sequence desc limit 1) = 'duplicate'`;

/** Every RFP closed as a duplicate. */
export function duplicateIds(db: Db): Set<string> {
  return new Set(db.all<{ rfp_id: string }>(sql.raw(DUPLICATE_IDS)).map((r) => r.rfp_id));
}

/** A WHERE clause that leaves duplicates out, for SQL over a column holding an RFP id. */
export function notDuplicate(column: SQLiteColumn | SQL): SQL {
  return sql`${column} not in (${sql.raw(DUPLICATE_IDS)})`;
}

/** The same, for raw SQL strings that alias a table: `notDuplicateRaw("m.rfp_id")`. */
export const notDuplicateRaw = (column: string) => `${column} not in (${DUPLICATE_IDS})`;
