import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";

/**
 * D-497, amended by D-605. "An RFP the team works on": the one rule for it. The CRM sync, its write-back and Today
 * all read it, so they never disagree about which RFPs are the team's own.
 *
 * An RFP counts as worked when it has a file or a question, or a person did anything on it in Signet: recorded a
 * receipt, an outcome or a decision, named its lead or writer, set its stage or a detail. The record says who did
 * what, so the rule reads it there and needs no list of acts. What the CRM itself wrote (its sync, its import run by a
 * person, its links and write-backs) is not the team's work. An RFP that only came in from the CRM and that nobody
 * touched is not worked: the CRM still moves it.
 */
export function workedRfpIds(db: Db, among?: readonly string[]): Set<string> {
  if (among && !among.length) return new Set();
  // Today and Ask read it on every load for the few RFPs with a CRM record, so it can be scoped to them.
  // Per RFP through its event index, stopping at the first person's act: the record is the largest table.
  const only = (col: SQL) => (among ? sql` and ${col} in (${sql.join(among.map((id) => sql`${id}`), sql`, `)})` : sql``);
  return new Set(
    db
      .all<{ rfp_id: string }>(
        sql`select rfp_id from package_items where 1${only(sql`rfp_id`)} union select rfp_id from requirements where 1${only(sql`rfp_id`)} union select r.rfp_id from rfp_opportunities r where exists (select 1 from workflow_events where workflow_events.rfp_id = r.rfp_id and ${PERSON_NOT_CRM})${only(sql`r.rfp_id`)}`,
      )
      .map((r) => r.rfp_id),
  );
}

/** An event a person wrote that is not the CRM's own: not a crm or zoho event, and not one the import wrote on a person's run. */
const PERSON_NOT_CRM = sql.raw(
  `actor_type = 'user' and event_type not like 'crm.%' and event_type not like 'zoho.%' and coalesce(json_extract(metadata, '$.source'), '') <> 'crm' and coalesce(json_extract(metadata, '$.via'), '') <> 'zoho_import'`,
);

/** One RFP: is it the team's own work? */
export function isWorked(db: Db, rfp_id: string): boolean {
  return workedRfpIds(db, [rfp_id]).has(rfp_id);
}
