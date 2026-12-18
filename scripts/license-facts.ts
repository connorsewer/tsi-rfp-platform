/**
 * D-640. `npx tsx scripts/license-facts.ts --entry <Library entry id> --expert <People id or full name> --as-of <YYYY-MM-DD> [--apply --actor <first.last>]`.
 * On the live copy it runs as node (docs/DEPLOY.md), so the database's -wal and -shm files stay the app's:
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/license-facts.ts ...
 *
 * Makes one fact per license in a Library entry that holds a licensing matrix (`lib/facts/license-facts.ts`): the
 * license number as its value, the end date as its valid-through day (its next check), the person --expert names as its
 * expert, dated --as-of (the day the matrix says it was true) and left unconfirmed. Rows with no license (exempt, not
 * required, N/A) get none. A fact whose name is already in Facts is left as it is, so a second run adds nothing. Each
 * added fact can be deleted on Facts, with Undo.
 *
 * Without --apply it writes nothing and prints what it would add. With --apply it first copies the database to
 * data/backups/ (and takes a bucket backup where backups run); if the volume has too little room for the copy, or either
 * backup fails, it stops. Then, in one transaction under the named person, it adds the facts; if any one is refused,
 * nothing is written. It opens the database without running migrations. Env: DATABASE_PATH (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { backupNow, backupOn } from "@/lib/backup/backup";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { people } from "@/lib/domain/schema";
import { seedLicenseFacts, type LicenseLine } from "@/lib/facts/license-facts";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const stop = (why: string): never => {
  console.error(`${why} Nothing was written.`);
  process.exit(1);
};

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) stop(ROOT_ON_LIVE_DB);
const apply = process.argv.includes("--apply");
const actor = flag("actor");
const entry_id = flag("entry");
const expertIn = flag("expert");
const as_of = flag("as-of");
if (apply && !actor) stop("--apply needs --actor <first.last>: the person whose go this is.");
if (!entry_id || !expertIn || !as_of) stop("--entry <Library entry id>, --expert <People id or full name> and --as-of <YYYY-MM-DD> are needed.");

const sqlite = new Database(file, { fileMustExist: true });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 10000");
const db = drizzle(sqlite, { schema }) as unknown as Db;

// The expert by People id, or by full name when exactly one person has it, so no name lives in the code.
const everyone = db.select({ id: people.person_id, name: people.name }).from(people).all();
const byName = everyone.filter((p) => p.name.toLowerCase() === expertIn!.trim().toLowerCase());
const expert = everyone.find((p) => p.id === expertIn) ?? (byName.length === 1 ? byName[0] : null);
if (!expert) stop(byName.length > 1 ? listed(`${byName.length} people in People are named ${expertIn}. Give one People id:`, byName) : noOne(expertIn!));

/** No exact name: the people who share a word of it, so the run says which id to give in its place. */
function noOne(asked: string): string {
  const words = asked.toLowerCase().split(/[\s,.-]+/).filter((w) => w.length > 2);
  const near = everyone.filter((p) => p.name.toLowerCase().split(/[\s,.-]+/).some((w) => words.includes(w)));
  return near.length ? listed(`No one in People has the id or name ${asked}. These names are close; give one People id:`, near) : `No one in People has the id or name ${asked}, or a name with a word of it.`;
}

function listed(head: string, list: Array<{ id: string; name: string }>): string {
  return [head, ...list.slice(0, 10).map((p) => `  ${p.name}  ${p.id}`)].join("\n");
}
console.log(`Expert: ${expert!.name} (${expert!.id}).`);

const show = (lines: LicenseLine[], skipped: Array<{ place: string; why: string }>) => {
  for (const l of lines) console.log(`  ${l.outcome.padEnd(7)} ${l.label}: ${l.value_text}, valid through ${l.ends ?? "no end date"}${l.why ? `  (${l.why})` : ""}`);
  if (skipped.length) console.log(`\nNo fact for ${skipped.length} rows:\n${skipped.map((s) => `  ${s.place}: ${s.why}`).join("\n")}`);
  const add = lines.filter((l) => l.outcome === "add").length;
  console.log(`\n${add} to add, ${lines.length - add} already in Facts or refused.`);
};

if (!apply) {
  const r = seedLicenseFacts(db, { entry_id: entry_id!, owner_id: expert!.id, actor_id: "dry-run", as_of: as_of!, apply: false });
  if ("refused" in r) stop(r.refused);
  else {
    console.log("\nWould add:");
    show(r.lines, r.skipped);
  }
  console.log("\nDry run: nothing written. Add --apply --actor <first.last> (with the same flags) to do the above.");
  process.exit(0);
}

// tsx runs scripts as CommonJS, which has no top-level await, so the writing half runs in one async function.
async function main() {
  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-license-facts-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < fs.statSync(path.resolve(file)).size * 2) stop("The volume has too little room for a safe copy of the database.");
  await sqlite.backup(copy);
  console.log(`Copied the database to ${copy}.`);
  if (backupOn()) {
    try {
      const b = await backupNow(db, { actor_type: "user", actor_id: actor! });
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      stop(`The bucket backup failed: ${error instanceof Error ? error.message : String(error)}.`);
    }
  } else {
    console.log("Bucket backups are off here, so the copy above is the only backup.");
  }

  class Refused extends Error {}
  try {
    db.transaction(() => {
      const r = seedLicenseFacts(db, { entry_id: entry_id!, owner_id: expert!.id, actor_id: actor!, as_of: as_of!, apply: true });
      if ("refused" in r) throw new Refused(r.refused);
      show(r.lines, r.skipped);
      if (r.lines.some((l) => l.outcome === "refused")) throw new Refused("A fact was refused, so nothing was written.");
    });
  } catch (error) {
    stop(error instanceof Refused ? error.message : `${error instanceof Error ? error.message : String(error)}.`);
  }
  console.log("Done.");
}

void main();
