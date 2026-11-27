/**
 * `npx tsx scripts/answer-cell-twins.ts --rfp <rfp id> [--apply --actor <People id>]`
 *
 * A question a read listed twice for one answer cell (PECO, `lib/extract/answer-cell-twins.ts`). With no
 * flag it is a dry run: one line per twin, the row it repeats, and whether it can come off or why it stays.
 * `--apply`, only on Connor's go, copies the database to data/backups/ (and takes a bucket backup where
 * backups run), then removes each twin as Remove a requirement does, as the named person. Each one comes
 * back with Put back on the Requirements page. Running it again lists only the twins that stay.
 *
 * No model is called. On the live copy it runs as node (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/answer-cell-twins.ts --rfp <id>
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
import { answerCellsLeftApart, answerCellTwins, removeAnswerCellTwins, type Twin } from "@/lib/extract/answer-cell-twins";
import { registerEmailKey } from "@/lib/people/email-sql";

const flag = (name: string) => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]] : []))[0] ?? null;
const line = (t: Twin) => `${t.cell}: ${t.twin.label ?? t.twin.requirement_id} repeats ${t.kept.label ?? t.kept.requirement_id}. ${t.stays ? `Stays: ${t.stays}` : "Comes off."}`;

async function main() {
  const rfp_id = flag("rfp");
  const actor_id = flag("actor");
  const apply = process.argv.includes("--apply");
  if (!rfp_id) return console.error("Name the RFP: --rfp <rfp id>.");
  if (apply && !actor_id) return console.error("--apply needs the person it is done as: --actor <People id>.");
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) {
    console.error(ROOT_ON_LIVE_DB);
    process.exit(1);
  }
  const sqlite = new Database(file, { fileMustExist: true });
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;

  const twins = answerCellTwins(db, rfp_id);
  console.log([`# Questions listed twice for one answer cell${apply ? "" : " (dry run: nothing written)"}`, "", ...twins.map(line)].join("\n"));
  const apart = answerCellsLeftApart(db, rfp_id);
  if (apart.length) {
    console.log(`\nSame words for one cell, read from more than one file or from none (${apart.length}). Only rows of the same file are twins:`);
    for (const a of apart) console.log(`${a.cell}: ${a.rows.map((r) => `${r.label ?? r.requirement_id} (${r.book})`).join(", ")}`);
  }
  const off = twins.filter((t) => !t.stays).length;
  console.log(`\n${twins.length === 1 ? "1 twin" : `${twins.length} twins`}: ${off} can come off, ${twins.length - off} stay.`);
  if (!off) return console.log("Nothing to do.");
  if (!apply) return console.log("Run again with --apply --actor <People id>, on Connor's go, to write it. It backs up first.");

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-answer-cell-twins-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < fs.statSync(path.resolve(file)).size * 2) {
    console.error("The volume has too little room for a safe copy. Nothing was written.");
    process.exit(1);
  }
  await sqlite.backup(copy);
  console.log(`\nCopied the database to ${copy}.`);
  if (backupOn()) {
    try {
      const b = await backupNow(db, { actor_type: "user", actor_id: actor_id! });
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  } else console.log("Backups do not run on this copy; the copy above is the backup.");

  const r = sqlite.transaction(() => removeAnswerCellTwins(db, rfp_id, actor_id!))();
  console.log(`Done: ${r.removed.length} taken off the list.${r.stayed.length ? ` ${r.stayed.length} stay.` : ""} Each comes back with Put back on the Requirements page.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
