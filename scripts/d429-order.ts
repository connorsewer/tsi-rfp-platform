/**
 * `npx tsx scripts/d429-order.ts [--dry-run | --apply [--include <RFP name or id>]... | --undo <rfp id>] [--actor <People id>]`
 *
 * D-429, part 1. Before the Requirements list reads rows in their stored order (part 2), this puts the
 * stored order of each RFP with no headings in the order its list shows today (`lib/extract/order-fix.ts`
 * says what it changes and what it leaves alone).
 *
 * - `--dry-run` (also with no flag) writes nothing. One plain line per RFP that would change: how many rows
 *   move, one before and after example, and whether its Word response (and compliance matrix), gates export
 *   and contract exceptions table change order. Then the RFPs it leaves alone and why.
 * - `--apply`, only on Connor's go, first copies the database to data/backups/ and, where backups run (the
 *   live site), takes a bucket backup as Settings › System's Back up now does. If either fails it stops
 *   before writing. Then one transaction and one `requirements.reordered` event per RFP. `--include` adds an
 *   RFP that is in review. Running it again finds nothing to do.
 * - `--undo <rfp id>` puts back the ordinals the last apply changed on that RFP, for rows nobody renumbered
 *   since.
 *
 * No model is called. It opens the database without running migrations. On the live copy it runs as node
 * (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/d429-order.ts --dry-run
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { backupNow, backupOn } from "@/lib/backup/backup";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { orderFixReport } from "@/lib/extract/order-fix-report";
import { applyOrderFix, planOrderFix, undoOrderFix } from "@/lib/extract/order-fix";
import { registerEmailKey } from "@/lib/people/email-sql";

const flags = (name: string): string[] => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]] : []));
const apply = process.argv.includes("--apply");
const undo = flags("undo")[0] ?? null;
const named = flags("actor")[0] ?? null;
const actor = named ? { actor_type: "user" as const, actor_id: named } : { actor_type: "system" as const, actor_id: "Signet" };

async function main() {
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) {
    console.error(ROOT_ON_LIVE_DB);
    process.exit(1);
  }
  const sqlite = new Database(file, { fileMustExist: true });
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;

  if (undo) {
    const r = undoOrderFix(db, undo, actor);
    if (!r) return console.log("That RFP has no order change to put back.");
    return console.log(`Put back: ${r.back} rows.${r.changed_since ? ` ${r.changed_since} rows were renumbered since, so they stay.` : ""}`);
  }

  const plan = planOrderFix(db, { include: flags("include") });
  console.log([`# D-429: stored order set to the list's order${apply ? "" : " (dry run: nothing written)"}`, "", ...orderFixReport(plan)].join("\n"));
  if (!plan.rfps.length) return console.log("\nNothing to do.");
  if (!apply) return console.log("\nRun again with --apply, on Connor's go, to write it. It backs up first.");

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-d429-order-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const size = fs.statSync(path.resolve(file)).size;
  const disk = fs.statfsSync(path.dirname(copy));
  const free = disk.bavail * disk.bsize;
  if (free < size * 2) {
    console.error(`The volume has ${Math.round(free / 1e6)} MB free and the database is ${Math.round(size / 1e6)} MB, too little room for a safe copy. Nothing was written.`);
    process.exit(1);
  }
  await sqlite.backup(copy);
  console.log(`\nCopied the database to ${copy} (${Math.round(fs.statSync(copy).size / 1e6)} MB).`);
  if (backupOn()) {
    try {
      const b = await backupNow(db, actor);
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  } else console.log("Backups do not run on this copy; the copy above is the backup.");

  const { written, changed_since } = applyOrderFix(db, plan, actor);
  console.log(`Done: ${written.length === 1 ? "1 RFP" : `${written.length} RFPs`} set${changed_since.length ? `; changed since the count, so left alone: ${changed_since.join(", ")}` : ""}.`);
  const left = planOrderFix(db, { include: flags("include") }).rfps.length;
  console.log(left ? `${left === 1 ? "1 RFP still differs" : `${left} RFPs still differ`}: run the dry run again.` : "None left.");
  if (written.length) console.log("To put one back: npx tsx scripts/d429-order.ts --undo <rfp id> (ids are in the operator section above).");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
