/**
 * D-597. Re-match of the sent answers already in the Library's record (`src/lib/library/rematch.ts`).
 *
 *   npx tsx scripts/rematch-shipped.ts                     dry run: prints what --apply would change, changes nothing
 *   npx tsx scripts/rematch-shipped.ts --apply             changes those rows and prints the event id to revert with
 *   npx tsx scripts/rematch-shipped.ts --revert <event_id> puts every changed row back
 *
 * A live data change: a super admin runs it over railway ssh, the dry run first. The report prints to the terminal; to keep it,
 * add `> ./data/rematch-dry-run.txt` (the app's own data folder) and read it with `cat`. The dry run's "would set N" is the count --apply prints.
 * No model calls. Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import { openAppDb } from "@/lib/domain/db";
import { applyRematch, planRematch, rematchReport, revertRematch } from "@/lib/library/rematch";

const ACTOR = "script.rematch-shipped";

function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const [flag, arg] = process.argv.slice(2);
  if (flag === "--apply") {
    const r = applyRematch(db, ACTOR);
    console.log(`Set ${r.changed} sent answers to a new answer, across ${r.entries} library entries.\nTo put them back: npx tsx scripts/rematch-shipped.ts --revert ${r.event_id}`);
    return;
  }
  if (flag === "--revert") {
    if (!arg) {
      console.error("Usage: npx tsx scripts/rematch-shipped.ts --revert <event_id>");
      process.exit(2);
    }
    const r = revertRematch(db, arg, ACTOR);
    if (!r.ok) {
      console.error(r.message);
      process.exit(1);
    }
    console.log(`Put back ${r.restored} sent answers as they were matched before.${r.skipped ? ` ${r.skipped} changed since and stay as they are.` : ""}`);
    return;
  }
  if (flag) {
    console.error(`Unknown option ${flag}. Run with no option for the dry run, --apply, or --revert <event_id>.`);
    process.exit(2);
  }
  console.log("Dry run. Nothing is changed.\n");
  console.log(rematchReport(planRematch(db)));
}

main();
