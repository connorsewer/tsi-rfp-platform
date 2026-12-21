/**
 * `npx tsx scripts/measures.ts [--json]` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/measures.ts`)
 *
 * D-450, the Phase 0 measures. One line per RFP people worked in Signet: days from the first package file to
 * the confirmed list, the first and last draft, the first approval, the last download and the receipt; fixes to
 * the question list and fixes per 100 requirements; time in Signet; how much of the first AI drafts people
 * kept, and (D-595) how much of each first AI draft is in the final the team sent, from the uploaded proposal. Then the calibration table: what Signet recommended, what a person decided, how the bid went.
 * Opens the database DATABASE_PATH names read-only, so it runs no migration and writes nothing.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { calibration, measureAll, type RfpMeasures } from "@/lib/measures/measures";
import { registerEmailKey } from "@/lib/people/email-sql";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;
const rows = measureAll(db);
const calib = calibration(db);
sqlite.close();

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ measures: rows, calibration: calib }, null, 2));
  process.exit(0);
}

const d = (x: number | null) => (x === null ? "-" : String(x));
const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);
const hours = (m: RfpMeasures) => (m.touch_minutes / 60).toFixed(1);
console.log("# D-450 measures (days from the first package file; time in Signet only, not Word or email)\n");
console.log(["RFP", "stage", "list confirmed", "first draft", "last draft", "first approval", "last download", "receipt", "requirements", "fixes", "fixes per 100", "hours in Signet", "people", "AI answers approved", "first-draft words kept", "hand-first answers", "paired with the sent final", "first-draft words in the final", "final words the first draft had"].join(" | "));
for (const m of rows.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""))) {
  console.log(
    [`${m.issuer_name ?? ""}: ${m.rfp_name}`, m.lifecycle_state, d(m.days.list_confirmed), d(m.days.first_draft), d(m.days.last_draft), d(m.days.first_approval), d(m.days.last_download), d(m.days.receipt), m.requirements, m.fixes, d(m.fixes_per_100), hours(m), m.people, m.survival.ai_first, pct(m.survival.ai_first_mean), m.survival.hand_first, m.final.paired, pct(m.final.kept_mean), pct(m.final.covered_mean)].join(" | "),
  );
}

console.log("\n# Calibration: recommended, decided, outcome (counts, not rates)\n");
const key = (r: (typeof calib)[number]) => `${r.recommended ?? "none"} -> ${r.decided ?? "none"} -> ${r.outcome ?? "no counted outcome"}`;
const tally = new Map<string, number>();
for (const r of calib) tally.set(key(r), (tally.get(key(r)) ?? 0) + 1);
for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`${n} | ${k}`);
console.log(`\n${calib.filter((r) => r.overridden).length} of ${calib.length} decisions overrode the recommendation.`);
