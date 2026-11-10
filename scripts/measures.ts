/**
 * `npx tsx scripts/measures.ts [--json]` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/measures.ts`)
 *
 * D-450, the Phase 0 measures. One line per RFP people worked in Signet: days from the first package file to
 * the confirmed list, the first and last draft, the first approval, the last download and the receipt; fixes to
 * the question list and fixes per 100 requirements; time in Signet; how much of the first AI drafts people
 * kept. PR 1b adds where the time went (checking against writing), the first act against the first confirm,
 * slots against rows, and the buyer's files by kind (it opens each stored file read only to count PDF form
 * fields; `--no-files` skips that, and on the live site it is best run while no scan is being read). Then the
 * calibration table: what Signet recommended, what a person decided, how the bid went.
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
import { type BuyerFile, buyerFiles } from "@/lib/measures/forms";
import { calibration, measureAll, type RfpMeasures } from "@/lib/measures/measures";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const db = drizzle(sqlite, { schema }) as unknown as Db;

async function main() {
  const rows = measureAll(db);
  const calib = calibration(db);
  // --no-files skips opening the stored files, so the time tables can run alone.
  const withFiles = !process.argv.includes("--no-files");
  const files = new Map<string, BuyerFile[]>();
  if (withFiles) for (const m of rows) files.set(m.rfp_id, await buyerFiles(db, m.rfp_id));
  sqlite.close();

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ measures: rows, files: Object.fromEntries(files), calibration: calib }, null, 2));
    return;
  }

  const d = (x: number | null) => (x === null ? "-" : String(x));
  const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`);
  const hours = (m: RfpMeasures) => (m.touch_minutes / 60).toFixed(1);
  const h = (minutes: number) => (minutes / 60).toFixed(1);
  const name = (m: RfpMeasures) => `${m.issuer_name ?? ""}: ${m.rfp_name}`;
  console.log("# D-450 measures (days from the first package file; time in Signet only, not Word or email)\n");
  console.log(["RFP", "stage", "list confirmed", "first draft", "last draft", "first approval", "last download", "receipt", "requirements", "fixes", "fixes per 100", "hours in Signet", "people", "AI answers approved", "first-draft words kept", "hand-first answers"].join(" | "));
  for (const m of rows.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""))) {
    console.log(
      [name(m), m.lifecycle_state, d(m.days.list_confirmed), d(m.days.first_draft), d(m.days.last_draft), d(m.days.first_approval), d(m.days.last_download), d(m.days.receipt), m.requirements, m.fixes, d(m.fixes_per_100), hours(m), m.people, m.survival.ai_first, pct(m.survival.ai_first_mean), m.survival.hand_first].join(" | "),
    );
  }

  console.log("\n# Reading (days from the first package file; hours in Signet by the main kind of act in each 5-minute window)\n");
  console.log(["RFP", "first act by a person", "list first confirmed", "list last confirmed", "hours checking", "of which list", "extraction", "package files", "hours on gates", "hours writing", "other", "rows", "question rows", "rows answered", "spreadsheet cells"].join(" | "));
  for (const m of rows) {
    console.log(
      [name(m), d(m.days.first_person_act), d(m.days.list_first_confirmed), d(m.days.list_confirmed), h(m.minutes.checking), h(m.minutes.list), h(m.minutes.extraction), h(m.minutes.package), h(m.minutes.gates), h(m.minutes.writing), h(m.minutes.other), m.requirements, m.rows.questions, m.rows.answered, m.rows.cells].join(" | "),
    );
  }

  if (withFiles) {
    console.log("\n# The buyer's files by kind (forms: the files a person marked as a questionnaire, pricing, submission form or attachment)\n");
    const KINDS = ["fillable_pdf", "flat_pdf", "unreadable_pdf", "word", "spreadsheet", "other", "missing"] as const;
    console.log(["RFP", "files", ...KINDS, "forms", ...KINDS.map((k) => `forms ${k}`)].join(" | "));
    for (const m of rows) {
      const all = files.get(m.rfp_id) ?? [];
      const forms = all.filter((f) => f.form);
      const count = (list: BuyerFile[], k: string) => list.filter((f) => f.kind === k).length;
      console.log([name(m), all.length, ...KINDS.map((k) => count(all, k)), forms.length, ...KINDS.map((k) => count(forms, k))].join(" | "));
    }
  }

  console.log("\n# Calibration: recommended, decided, outcome (counts, not rates)\n");
  const key = (r: (typeof calib)[number]) => `${r.recommended ?? "none"} -> ${r.decided ?? "none"} -> ${r.outcome ?? "no counted outcome"}`;
  const tally = new Map<string, number>();
  for (const r of calib) tally.set(key(r), (tally.get(key(r)) ?? 0) + 1);
  for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`${n} | ${k}`);
  console.log(`\n${calib.filter((r) => r.overridden).length} of ${calib.length} decisions overrode the recommendation.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
