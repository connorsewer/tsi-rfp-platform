/**
 * D-546. Retire by rule the Library entries nobody has used, sent, cited, reviewed or edited
 * (`src/lib/library/retire-rule.ts` holds the rule). On the live copy it runs as node (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/retire-unused.ts ...
 *
 * Three steps, each a separate run:
 *   1. Dry run (the default; writes no Library row). `--keep <file>` names the entries the latest backtest
 *      cited or found closest to what TSI sent (any text; every entry id in it counts), which the rule keeps.
 *      The Nov 2026 backtest's ids ship in scripts/retire-unused/. It prints how many entries each reason
 *      keeps, saves the list it would retire as data/retire-unused/<list id>.json next to the database, and
 *      prints the list id. `--csv` prints the list as CSV instead, for a person to read.
 *   2. `--apply --list <list id> --actor <first.last>`, on Connor's go on that exact list. It refuses a list
 *      made without the backtest's ids. It copies the database to data/backups/ first and, where backups run,
 *      takes a bucket backup; if either fails it writes nothing. Then it retires the listed entries the rule
 *      still retires, as one bulk batch under that person, and names any entry kept since the list was made.
 *   3. `--undo <batch id> --actor <first.last>` puts the whole batch back (the Library's bulk Undo).
 *      One entry comes back from its own page: Trust, Return to review.
 * It opens the database without running migrations. Env: DATABASE_PATH (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { backupNow, backupOn } from "@/lib/backup/backup";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { undoBulkChange } from "@/lib/library/bulk";
import { idsNamedIn, KEEP_REASONS, KEEP_WORDS, retireListed, retireReview } from "@/lib/library/retire-rule";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) fail(ROOT_ON_LIVE_DB);
const sqlite = new Database(file, { fileMustExist: true });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 10000");
const db = drizzle(sqlite, { schema }) as unknown as Db;
const lists = path.join(path.dirname(path.resolve(file)), "retire-unused");
const actor = flag("actor");

interface SavedList {
  list_id: string;
  made_at: string;
  backtest_ids: number;
  backtest_file: string | null;
  ids: string[];
}

const csvCell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

async function backUp(label: string) {
  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-${label}-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const size = fs.statSync(path.resolve(file)).size;
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < size * 2) fail(`The volume has too little room for a safe copy of the ${Math.round(size / 1e6)} MB database. Nothing was written.`);
  await sqlite.backup(copy);
  console.log(`Copied the database to ${copy}.`);
  if (!backupOn()) return;
  try {
    const b = await backupNow(db, { actor_type: "user", actor_id: actor! });
    console.log(`Bucket backup taken: ${b.key}.`);
  } catch (error) {
    fail(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function dryRun() {
  const keep = flag("keep");
  const named = keep ? idsNamedIn(fs.readFileSync(keep, "utf8")) : new Set<string>();
  const review = retireReview(db, { named });
  const ids = review.candidates.map((c) => c.id);
  const list_id = createHash("sha256").update(ids.join("\n")).digest("hex").slice(0, 12);
  fs.mkdirSync(lists, { recursive: true });
  const saved: SavedList = { list_id, made_at: new Date().toISOString(), backtest_ids: named.size, backtest_file: keep, ids };
  fs.writeFileSync(path.join(lists, `${list_id}.json`), JSON.stringify(saved));
  if (process.argv.includes("--csv")) {
    console.log(["list_id", "id", "title", "origin", "created", "characters", "first words"].join(","));
    for (const c of review.candidates) console.log([list_id, c.id, c.title, c.origin, c.created_at.slice(0, 10), c.chars, c.text.replace(/\s+/g, " ").slice(0, 160)].map(csvCell).join(","));
    return;
  }
  console.log(`Entries the rule would retire: ${ids.length}. List id: ${list_id}.`);
  console.log(`Entries it keeps, by the first reason that holds:`);
  for (const r of KEEP_REASONS) if (review.kept[r]) console.log(`- ${KEEP_WORDS[r]}: ${review.kept[r]}`);
  console.log(named.size ? `Backtest ids read: ${named.size}.` : `No backtest ids given (--keep <file>), so this list cannot be applied.`);
  console.log(`\nDry run: no Library entry changed. The list is saved for --apply --list ${list_id}. Add --csv to print it.`);
}

async function apply() {
  if (!actor?.trim()) fail("--apply needs --actor <first.last>: the person whose go this is.");
  const id = flag("list") ?? fail("--apply needs --list <list id> from the dry run.");
  const at = path.join(lists, `${path.basename(id)}.json`);
  if (!fs.existsSync(at)) fail(`No saved list ${id}. Run the dry run first.`);
  const saved = JSON.parse(fs.readFileSync(at, "utf8")) as SavedList;
  if (!saved.backtest_ids) fail("That list was made without the backtest's ids. Make it again with --keep <file>.");
  await backUp("retire-unused");
  const started = Date.now();
  const r = retireListed(db, { ids: saved.ids, actor_id: actor! });
  console.log(`${r.message} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  for (const x of r.left) console.log(`- kept ${x.id}: ${x.reason === "not_found" ? "no longer in the Library" : KEEP_WORDS[x.reason]}`);
  if (!r.ok) process.exit(1);
  console.log(`Batch ${r.batch_id}. To put every entry back: --undo ${r.batch_id} --actor <first.last>.`);
}

function undo() {
  if (!actor?.trim()) fail("--undo needs --actor <first.last>.");
  // Only the person running the script on the database can reach it, so they hold the editor's right.
  const r = undoBulkChange(db, { batch_id: flag("undo")!, actor_id: actor!, may_edit: true });
  console.log(r.message);
  if (!r.ok) process.exit(1);
}

if (process.argv.includes("--undo")) undo();
else if (process.argv.includes("--apply")) void apply();
else dryRun();
