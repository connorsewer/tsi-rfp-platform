/**
 * `npx tsx scripts/stage-drift.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/stage-drift.ts`)
 *
 * D-437. Lists RFPs whose stage differs from their last stage move on record (the CRM sync's silent write
 * before D-437), RFPs whose events show a move back to analysis after a later stage, and gaps in the chain of
 * stage events (a silent write that a later recorded move hid). So it can run at any time, with no CRM pause. Opens the database
 * DATABASE_PATH names read-only, so it runs no migration and writes nothing. Practice RFPs are listed apart.
 * Any repair is a person's call, one RFP at a time.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { stageDrift, type DriftRow } from "@/lib/rfp/stage-drift";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const { silent, backToAnalysis, chainGaps } = stageDrift(db);
db.close();

const print = <R extends DriftRow>(title: string, rows: R[], what: (r: R) => string) => {
  for (const [group, list] of [["Real RFPs", rows.filter((r) => !r.practice)], ["Practice RFPs", rows.filter((r) => r.practice)]] as const) {
    console.log(`\n${title}, ${group}: ${list.length}`);
    for (const r of list) console.log(`  ${r.name} (${r.rfp_id}): ${what(r)}, ${r.at}`);
  }
};
print("Stage differs from the last stage move on record", silent, (r) => `now ${r.stage}, last move recorded ${r.recorded}`);
print("Moved back to analysis after a later stage", backToAnalysis, (r) => `back from ${r.recorded}, now ${r.stage}`);
print("A stage event found a stage the event before it did not leave", chainGaps, (r) => `the event before left ${r.recorded}, this event found ${r.found}, now ${r.stage}`);
