/**
 * `npx tsx scripts/carry-gate-categories.ts [--apply] [--actor <your People id, e.g. connor.laughlin>]`
 *
 * D-578. Each gate category a person picked, apart from its row's, moves onto the row, where the gates export and
 * routing read it (`lib/extract/category-carry.ts` says which picks carry).
 *
 * - Without `--apply` it lists, per RFP, each row that changes and from what to what. It writes nothing.
 * - With `--apply` it first copies the database to data/backups/ and, where backups run (the live site), takes a
 *   bucket backup. If either fails it stops before writing. Then it writes every change in one transaction, each
 *   with a `requirement.edited` event, and counts again.
 *
 * Running it again finds nothing to do. No model is called. It opens the database without running migrations.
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
import { applyCategoryCarry, planCategoryCarry } from "@/lib/extract/category-carry";
import { label } from "@/lib/rfp/labels";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const named = flag("actor");
const actor = named ? { actor_type: "user" as const, actor_id: named } : { actor_type: "system" as const, actor_id: "scripts.carryGateCategories" };
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

async function main() {
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) {
    console.error(ROOT_ON_LIVE_DB);
    process.exit(1);
  }
  const sqlite = new Database(file, { fileMustExist: true });
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(sqlite, { schema }) as unknown as Db;

  const plan = planCategoryCarry(db);
  const names = new Map((sqlite.prepare(`SELECT rfp_id, rfp_name FROM rfp_opportunities`).all() as Array<{ rfp_id: string; rfp_name: string }>).map((r) => [r.rfp_id, r.rfp_name]));
  console.log(`# Gate categories a person picked, onto their rows${apply ? "" : " (count only: nothing written)"}\n`);
  if (!plan.length) return console.log("Nothing to do: every pick is already on its row.");
  const byRfp = Map.groupBy(plan, (c) => c.rfp_id);
  for (const [rfp_id, list] of byRfp) {
    console.log(`- ${names.get(rfp_id) ?? "(no name)"} (${rfp_id}): ${n(list.length, "row")}`);
    for (const c of list) console.log(`  ${c.label ?? c.requirement_id}: ${label(c.from)} to ${label(c.to)} (picked by ${c.picked_by})`);
  }
  if (!apply) return console.log(`\nRun again with --apply to change ${n(plan.length, "row")}. It backs up first.`);

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-d578-categories-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const size = fs.statSync(path.resolve(file)).size;
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < size * 2) {
    console.error("The volume has too little room for a safe copy of the database. Nothing was written.");
    process.exit(1);
  }
  await sqlite.backup(copy);
  console.log(`\nCopied the database to ${copy}.`);
  if (backupOn()) {
    try {
      const b = await backupNow(db, actor);
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  } else console.log("Backups do not run on this copy; the copy above is the backup.");
  const { written, skipped } = applyCategoryCarry(db, plan, actor);
  console.log(`Done: ${n(written, "row")} changed${skipped ? `, ${skipped} skipped because they changed since the count` : ""}. ${planCategoryCarry(db).length} left.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
