/**
 * `npx tsx scripts/authorization-drift.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/authorization-drift.ts`)
 *
 * D-438 dry run. Lists each submission authorization and what D-438 would do with it: used (a receipt followed),
 * revoked (replaced, or the RFP closed), and, for an open RFP's current one, whether the submission download
 * would ask for a new authorization (recorded before the Word export change in #943, package files changed since, or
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
import { count } from "@/lib/format/count";
import { momentWords } from "@/lib/format/date";
import { loadTeamZone } from "@/lib/time/team-zone";
import { registerEmailKey } from "@/lib/people/email-sql";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;
// Times read in the team's zone, as the app shows them.
const zone = loadTeamZone(db);
const rows = authorizationDrift(db);
sqlite.close();

const WORDS: Record<AuthDriftRow["becomes"], string> = {
  used: "would be marked used (a receipt followed)",
  revoked_replaced: "would be marked revoked (a later authorization replaced it)",
  revoked_closed: "would be marked revoked (the RFP closed with no receipt)",
  before_checksum_change: "OPEN RFP: recorded before the Word export change (#943), so the submission download would ask for a new authorization",
  package_changed: "OPEN RFP: the package files changed since, so the submission download would ask for a new authorization",
  answers_changed: "OPEN RFP: a person changed answers since, so the submission download would ask for a new authorization",
  package_file_missing: "OPEN RFP: package file missing, so this one could not be checked",
  current: "open RFP, still current: nothing changes",
};
for (const [group, list] of [["Real RFPs", rows.filter((r) => !r.practice)], ["Practice RFPs", rows.filter((r) => r.practice)]] as const) {
  const open = list.filter((r) => ["before_checksum_change", "package_changed", "answers_changed", "package_file_missing"].includes(r.becomes));
  console.log(`\n${group}: ${count(list.length, "authorization")}, ${count(open.length, "open RFP")} the submission download would stop`);
  for (const r of list) console.log(`  ${r.name} (${r.stage}), authorized ${momentWords(r.authorized_at, zone)}: ${WORDS[r.becomes]}${r.answers_changed ? ` (${count(r.answers_changed, "answer")} changed)` : ""}`);
}
