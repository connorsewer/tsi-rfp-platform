/**
 * `npx tsx scripts/count-matrix-notes.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-matrix-notes.ts`)
 *
 * Before the boot worker learns the `matrix_notes` kind, counts the Draft notes runs still waiting or
 * running, so none starts without a person seeing it first. Opens the database DATABASE_PATH names
 * read-only, so it runs no migration and writes nothing. One line per open run: its RFP, its state,
 * when it was made and when anything last vouched for it.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const rows = db
  .prepare(
    `SELECT j.job_id, j.status, j.created_at, coalesce(j.heartbeat_at, j.started_at, j.created_at) AS seen, j.progress_message, r.rfp_name
       FROM jobs j LEFT JOIN rfp_opportunities r ON r.rfp_id = j.rfp_id
      WHERE j.kind = 'matrix_notes' AND j.status IN ('queued', 'running')
      ORDER BY j.created_at`,
  )
  .all() as Array<{ job_id: string; status: string; created_at: string; seen: string; progress_message: string | null; rfp_name: string | null }>;
db.close();

const STALE_MS = 15 * 60_000;
const stale = rows.filter((r) => Date.now() - Date.parse(r.seen) >= STALE_MS);
console.log(`${rows.length} Draft notes runs waiting or running; ${stale.length} of them not vouched for in 15 minutes or more.`);
for (const r of rows) console.log(`${r.status.padEnd(8)} ${r.created_at}  last seen ${r.seen}  ${r.rfp_name ?? "(no RFP)"}  ${r.job_id}  ${r.progress_message ?? ""}`);
