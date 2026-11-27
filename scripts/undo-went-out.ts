/**
 * `npx tsx scripts/undo-went-out.ts <rfp id> [--apply --actor <account id>]`
 *
 * One RFP was marked "It went out" on the past-deadline card (Today, or Submit › Checklist) when it had not
 * gone out. The app has no act that undoes that mark, so this puts it back by hand:
 *
 * - The RFP goes back to the stage it left (the `previous_state` of that `rfp.state_changed` event), with
 *   submission_state "not_started". The move is an `rfp.state_changed` event marked `by_hand`, so a CRM
 *   re-import leaves the RFP alone, and it names the event it undoes.
 * - The CRM's Disposition goes back to blank, but only when the record, read live, holds the "Awaiting
 *   Response from Client/Prospect" that Signet writes. Status is left alone. The CRM is written first and
 *   read back: unless it now reads blank, nothing is written here. Then the app is written straight after,
 *   so the five-minute sync does not see one side changed and the other not.
 *
 * It refuses when the last stage move was not that mark, or when a receipt, an outcome or a submission
 * authorization exists: those mean more than the mark happened.
 *
 * With no --apply it writes nothing and says what it would do. --apply runs only on Connor's go, and copies
 * the database to data/backups/ first. On the live copy it runs as node (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/undo-went-out.ts <rfp id>
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import * as S from "@/lib/domain/schema";
import { transition } from "@/lib/decide/context";
import type { CrmAdapter } from "@/lib/crm/adapter";
import { zohoAdapter } from "@/lib/crm/zoho";
import { registerEmailKey } from "@/lib/people/email-sql";

const AWAITING = "Awaiting Response from Client/Prospect";
const DISPOSITION = "Disposition_Won_Lost";

/** The record's Status and Disposition as the CRM holds them now, read the way the sync reads them. Blank is null. */
async function crmNow(crm: CrmAdapter, recordId: string): Promise<{ status: string | null; disposition: string | null }> {
  const { rows } = await crm.readRfps();
  const row = rows.find((r) => r.cells["Record Id"] === recordId);
  if (!row) throw new Error(`the CRM has no record ${recordId}`);
  return { status: row.cells["Status"]?.trim() || null, disposition: row.cells["Disposition (Won / Lost)"]?.trim() || null };
}

const flag = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
};
const apply = process.argv.includes("--apply");
const rfpId = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--actor") ?? null;
const actorId = flag("actor");

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  if (!rfpId) stop("Name the RFP: npx tsx scripts/undo-went-out.ts <rfp id>");
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) stop(ROOT_ON_LIVE_DB);
  const sqlite = new Database(file, { fileMustExist: true, readonly: !apply });
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(registerEmailKey(sqlite), { schema: S }) as unknown as Db;

  const rfp = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfpId)).get();
  if (!rfp) stop(`No RFP ${rfpId}.`);
  console.log(`${rfp.rfp_name}`);
  console.log(`  Now: stage ${rfp.lifecycle_state}, submission ${rfp.submission_state}, due ${rfp.submission_deadline ?? "not set"}`);

  const last = db
    .select()
    .from(S.workflow_events)
    .where(and(eq(S.workflow_events.rfp_id, rfpId), eq(S.workflow_events.event_type, "rfp.state_changed")))
    .orderBy(desc(S.workflow_events.sequence))
    .limit(1)
    .get();
  const mark = last && last.metadata?.past_deadline === "sent" && last.new_state === rfp.lifecycle_state ? last : null;
  if (!mark || !mark.previous_state) stop('  The last stage move was not "It went out", so this script does nothing. Nothing was written.');
  console.log(`  Marked "It went out" by ${mark.actor_id} at ${mark.event_at} (event ${mark.sequence}), from stage ${mark.previous_state}.`);

  const has = (table: typeof S.submission_receipts | typeof S.outcome_records | typeof S.submission_authorizations, what: string) => {
    const n = db.select({ rfp_id: table.rfp_id }).from(table).where(eq(table.rfp_id, rfpId)).all().length;
    if (n) stop(`  It has ${n} ${what}. More than the mark happened, so this script does nothing. Nothing was written.`);
  };
  has(S.submission_receipts, "submission receipt(s)");
  has(S.outcome_records, "outcome record(s)");
  has(S.submission_authorizations, "submission authorization(s)");

  const link = rfp.zoho_rfp_record_id ? db.select().from(S.zoho_rfp_records).where(eq(S.zoho_rfp_records.zoho_record_id, rfp.zoho_rfp_record_id)).get() : undefined;
  const crm = zohoAdapter();
  let crmRecord: string | null = null;
  if (!link) console.log("  CRM: not linked, so nothing to change there.");
  else {
    // Read live, not the last sync's copy, which can be five minutes old.
    const live = await crmNow(crm, link.zoho_record_id).catch((error: unknown) => stop(`  Could not read the CRM record (${error instanceof Error ? error.message : String(error)}). Nothing was written.`));
    console.log(`  CRM record ${link.zoho_number ?? link.zoho_record_id} (read now): Status ${live.status ?? "blank"}, Disposition ${live.disposition ?? "blank"}.`);
    if (live.disposition === AWAITING) crmRecord = link.zoho_record_id;
    else console.log("  CRM: Disposition is not the Awaiting value Signet writes, so it is left alone.");
  }

  const to = mark.previous_state as RfpLifecycleState;
  console.log("");
  console.log(`Would: move the RFP back to ${to} (submission not_started)${crmRecord ? ", and set the CRM's Disposition back to blank" : ""}.`);
  if (rfp.submission_deadline && new Date(rfp.submission_deadline).getTime() < Date.now()) {
    console.log("Note: the due date has passed, so Today will ask \"Did this go out?\" again until the due date is changed on Fields.");
  }
  if (!apply) {
    sqlite.close();
    return console.log('\nDry run: nothing written. Run again with --apply --actor <account id>, on Connor\'s go.');
  }
  if (!actorId) stop("Name who is making the change: --actor <account id>, for example connor.laughlin. Nothing was written.");
  if (!db.select({ id: S.accounts.actor_id }).from(S.accounts).where(eq(S.accounts.actor_id, actorId)).get()) {
    stop(`No account has the id ${actorId}. Use the id Settings › People shows, for example connor.laughlin. Nothing was written.`);
  }

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-undo-went-out-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  await sqlite.backup(copy);
  console.log(`\nCopied the database to ${copy}.`);

  if (crmRecord) {
    // The CRM first: if it refuses, nothing is written here.
    const answer = await crm
      .updateRfps([{ id: crmRecord, fields: { [DISPOSITION]: null as unknown as string } }])
      .then(([a]) => a)
      .catch((error: unknown) => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
    if (!answer?.ok) stop(`The CRM refused the change (${answer?.message ?? "no answer"}). Nothing was written here.`);
    // Read it back: the change counts only when the CRM now holds a blank Disposition.
    const after = await crmNow(crm, crmRecord).catch(() => null);
    if (!after || after.disposition !== null) {
      stop(`The CRM accepted the change but its Disposition reads ${after ? `"${after.disposition}"` : "unknown (could not read it back)"}. Nothing was written here. Check the record in the CRM before running again.`);
    }
    console.log("CRM: Disposition is blank now (read back).");
  }
  try {
    db.transaction((tx) => {
      transition(tx as unknown as Db, {
        rfp_id: rfpId,
        from: rfp.lifecycle_state,
        to,
        correlation_id: rfpId,
        actor_id: actorId,
        actor_type: "user",
        reason: '"It went out" was marked by mistake; it has not gone out.',
        metadata: { by_hand: true, undoes_sequence: mark.sequence, crm_disposition_cleared: Boolean(crmRecord) },
        patch: { submission_state: "not_started" },
      });
      if (crmRecord) tx.update(S.zoho_rfp_records).set({ disposition: null }).where(eq(S.zoho_rfp_records.zoho_record_id, crmRecord)).run();
    });
  } catch (error) {
    stop(
      `${crmRecord ? "The CRM's Disposition is blank, but Signet still says sent" : "Signet still says sent"}: ${error instanceof Error ? error.message : String(error)}. Run the script again now${crmRecord ? ", before the next sync writes Awaiting back" : ""}.`,
    );
  }
  console.log(`Done: the RFP is back in ${to}.`);
  sqlite.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
