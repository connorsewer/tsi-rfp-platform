import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";

/**
 * D-497. "An RFP the team works on": the one rule for it. The CRM sync, its write-back and Today all read
 * it, so they never disagree about which RFPs are the team's own.
 *
 * An RFP counts as worked when someone added a file to it, Signet read questions from it, or a person set
 * its stage or a detail by hand. An RFP that only came in from the CRM and was never opened is not worked:
 * the CRM still moves it, because nobody here has done anything on it.
 */
export function workedRfpIds(db: Db, among?: readonly string[]): Set<string> {
  if (among && !among.length) return new Set();
  // Today and Ask read it on every load for the few RFPs with a CRM record, so it can be scoped to them.
  const only = (col: SQL) => (among ? sql` and ${col} in (${sql.join(among.map((id) => sql`${id}`), sql`, `)})` : sql``);
  return new Set(
    db
      .all<{ rfp_id: string }>(
        sql`select rfp_id from package_items where 1${only(sql`rfp_id`)} union select rfp_id from requirements where 1${only(sql`rfp_id`)} union select rfp_id from workflow_events where (event_type = 'rfp.details_edited' or (event_type = 'rfp.state_changed' and json_extract(metadata, '$.by_hand') = 1))${only(sql`rfp_id`)}`,
      )
      .map((r) => r.rfp_id),
  );
}

/** One RFP: is it the team's own work? */
export function isWorked(db: Db, rfp_id: string): boolean {
  return workedRfpIds(db, [rfp_id]).has(rfp_id);
}
