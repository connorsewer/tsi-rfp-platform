import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { typeByRule } from "@/lib/domain/actor-kind";

/**
 * D-497, amended by D-605. "An RFP the team works on": the rule the CRM sync and Today read, so the sync never moves
 * what Today shows as the team's.
 *
 * An RFP counts as worked when it has a file or a question, or a person did something on it in Signet: recorded a
 * receipt, an outcome or a decision, named its lead or writer, set its stage or a detail. The record says who did what,
 * so the rule reads it there and needs no list of acts. Left out: what the CRM itself wrote (its sync, its import run
 * by a person, its links and write-backs), acts that only read or copy the RFP out (`NOT_WORK`), and an act Undo took
 * back. An RFP that only came in from the CRM and that nobody worked on is not worked: the CRM still moves it.
 */
export function workedRfpIds(db: Db, among?: readonly string[]): Set<string> {
  return rfpIds(db, among, sql`exists (select 1 from workflow_events e where e.rfp_id = r.rfp_id and ${personsWork})`);
}

/**
 * D-605. What the automatic CRM write-back counts as the team's: D-497's first rule, a file, a question, a detail
 * edited or a stage set by hand. It stays narrower than `workedRfpIds` on purpose: widening it would start writing
 * Signet's fields to live CRM records the team only named a writer on or decided: an outward change a bid fix
 * does not make on its own.
 */
export function handWorkedRfpIds(db: Db, among?: readonly string[]): Set<string> {
  return rfpIds(
    db,
    among,
    sql`exists (select 1 from workflow_events e where e.rfp_id = r.rfp_id and (e.event_type = 'rfp.details_edited' or (e.event_type = 'rfp.state_changed' and json_extract(e.metadata, '$.by_hand') = 1)))`,
  );
}

/** One RFP: is it the team's own work? */
export function isWorked(db: Db, rfp_id: string): boolean {
  return workedRfpIds(db, [rfp_id]).has(rfp_id);
}

/** Acts that only read the RFP or copy it out: a download or export, a shared Ask chat, a note to oneself, an email sent, a link copied. */
export const NOT_WORK: readonly string[] = [
  "export.%", "ask.%", "ask_note.%", "email.%", "proposal.downloaded", "go_no_go.summary_exported", "rfp.exported", "activity.exported",
  "expert_page.link_copied", "expert.reminder_copied", "department.reminder_copied", "prompt.read",
];

/** An event a person wrote, that the CRM did not write on their run, that is work, and that no Undo took back. */
const personsWork = sql.join(
  [
    sql`${typeByRule(sql`e.actor_id`)} = 'user'`,
    sql`e.event_type not like 'crm.%' and e.event_type not like 'zoho.%'`,
    sql`coalesce(json_extract(e.metadata, '$.source'), '') <> 'crm' and coalesce(json_extract(e.metadata, '$.via'), '') <> 'zoho_import'`,
    ...NOT_WORK.map((t) => (t.endsWith("%") ? sql`e.event_type not like ${t}` : sql`e.event_type <> ${t}`)),
    sql`json_extract(e.metadata, '$.reverses') is null`,
    sql`not exists (select 1 from workflow_events u where u.rfp_id = e.rfp_id and json_extract(u.metadata, '$.reverses') = e.event_id)`,
  ],
  sql` and `,
);

/** RFPs with a file, a question, or an event `on` finds. Per RFP through its event index: the record is the largest table. */
function rfpIds(db: Db, among: readonly string[] | undefined, on: SQL): Set<string> {
  if (among && !among.length) return new Set();
  // Today and Ask read it on every load for the few RFPs with a CRM record, so it can be scoped to them.
  const only = (col: SQL) => (among ? sql` and ${col} in (${sql.join(among.map((id) => sql`${id}`), sql`, `)})` : sql``);
  return new Set(
    db
      .all<{ rfp_id: string }>(
        sql`select rfp_id from package_items where 1${only(sql`rfp_id`)} union select rfp_id from requirements where 1${only(sql`rfp_id`)} union select r.rfp_id from rfp_opportunities r where ${on}${only(sql`r.rfp_id`)}`,
      )
      .map((r) => r.rfp_id),
  );
}
