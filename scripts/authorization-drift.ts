/**
 * `npx tsx scripts/authorization-drift.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/authorization-drift.ts`)
 *
 * D-438 dry run. Lists each submission authorization and what D-438 would do with it: used (a receipt followed),
 * revoked (replaced, or the RFP closed), and, for an open RFP's current one, whether the submission download
 * would ask for a new authorization (recorded before the #943 checksum change, package files changed since, or
 * answers a person changed since). Opens the database DATABASE_PATH names read-only, so it runs no migration
 * and writes nothing. Practice RFPs are listed apart.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { Db } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { authorizationDrift, type AuthDriftRow } from "@/lib/export/authorization-drift";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const rows = authorizationDrift(drizzle(sqlite, { schema }) as unknown as Db);
sqlite.close();

const WORDS: Record<AuthDriftRow["becomes"], string> = {
  used: "would be marked used (a receipt followed)",
  revoked_replaced: "would be marked revoked (a later authorization replaced it)",
  revoked_closed: "would be marked revoked (the RFP closed with no receipt)",
  before_checksum_change: "OPEN RFP: recorded before the checksum change, so the download would ask for a new authorization",
  package_changed: "OPEN RFP: the package files changed since, so the download would ask for a new authorization",
  answers_changed: "OPEN RFP: a person changed answers since, so the download would ask for a new authorization",
  current: "open RFP, still current: nothing changes",
};
for (const [group, list] of [["Real RFPs", rows.filter((r) => !r.practice)], ["Practice RFPs", rows.filter((r) => r.practice)]] as const) {
  const open = list.filter((r) => ["before_checksum_change", "package_changed", "answers_changed"].includes(r.becomes));
  console.log(`\n${group}: ${list.length} authorizations, ${open.length} on open RFPs the download would stop`);
  for (const r of list) console.log(`  ${r.name} (${r.stage}), authorized ${r.authorized_at}: ${WORDS[r.becomes]}${r.answers_changed ? ` (${r.answers_changed} answer changes)` : ""}`);
}
