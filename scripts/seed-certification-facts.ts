/**
 * D-553. `npx tsx scripts/seed-certification-facts.ts --keeper <People id> [--apply --actor <first.last>]`. On the live copy it
 * runs as node (docs/DEPLOY.md), so the database's -wal and -shm files stay the app's:
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/seed-certification-facts.ts
 *
 * Replaces the one-line Certifications list with one fact per certification (D-553):
 * SOC 2 Type II, PCI DSS 4.0, HIPAA, FISMA and NIST CSF 2.0 held, ISO 27001 aligned (not certified),
 * HITRUST not held. Each is kept by the person --keeper names and left unconfirmed: the keeper confirms
 * each one on Facts. Until this runs, the check reads the old list, so nothing changes on live before then.
 *
 * Without --apply it writes nothing and prints what it would add. With --apply it first copies the
 * database to data/backups/ (and takes a bucket backup where backups run); if the volume has too little
 * room for the copy, or either backup fails, it stops.
 * Then, in one transaction, under the named person, it adds the facts and reads every Library answer's
 * certification links again (a regex pass, no model). A standard that already has a fact is left as it
 * is, so a second run changes nothing. Each added fact can be deleted on Facts, with Undo.
 * It opens the database without running migrations. Env: DATABASE_PATH (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { backupNow, backupOn } from "@/lib/backup/backup";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { people } from "@/lib/domain/schema";
import { seedCertifications } from "@/lib/facts/certification-acts";
import { refreshFactLinks } from "@/lib/library/fact-links";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const apply = process.argv.includes("--apply");
const actor = flag("actor");
if (apply && !actor) {
  console.error("--apply needs --actor <first.last>: the person whose go this is.");
  process.exit(1);
}
const sqlite = new Database(file, { fileMustExist: true });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 10000");
const db = drizzle(sqlite, { schema }) as unknown as Db;

// Who keeps the certification facts (D-553, question B): a People id, so no name lives in the code.
const keeperId = flag("keeper");
if (!keeperId) {
  console.error("--keeper <People id> is needed: the person who keeps and confirms the certification facts.");
  process.exit(1);
}
const found = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, keeperId)).get();
if (!found) {
  console.error(`No person in People has the id ${keeperId}. Nothing was written.`);
  process.exit(1);
}
const keeper = found;
console.log(`Keeper: ${keeper.name} (${keeper.id}).`);

const show = (lines: ReturnType<typeof seedCertifications>) => {
  for (const l of lines) console.log(`  ${l.outcome.padEnd(7)} ${l.standard}: ${l.value_text}${l.why ? `  (${l.why})` : ""}`);
};

if (!apply) {
  console.log("\nWould add:");
  show(seedCertifications(db, { owner_id: keeper.id, actor_id: "dry-run", apply: false }));
  console.log("\nDry run: nothing written. Add --apply --actor <first.last> (with the same --keeper) to do the above.");
  process.exit(0);
}

// tsx runs scripts as CommonJS, which has no top-level await, so the writing half runs in one async function.
async function main() {
  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-seed-certification-facts-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const size = fs.statSync(path.resolve(file)).size;
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < size * 2) {
    console.error("The volume has too little room for a safe copy of the database. Nothing was written.");
    process.exit(1);
  }
  await sqlite.backup(copy);
  console.log(`Copied the database to ${copy}.`);
  if (backupOn()) {
    try {
      const b = await backupNow(db, { actor_type: "user", actor_id: actor! });
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  } else {
    console.log("Bucket backups are off here, so the copy above is the only backup.");
  }

  class Refused extends Error {}
  try {
    db.transaction(() => {
      const lines = seedCertifications(db, { owner_id: keeper.id, actor_id: actor!, apply: true });
      show(lines);
      if (lines.some((l) => l.outcome === "refused")) throw new Refused("A fact was refused, so nothing was written.");
      const links = refreshFactLinks(db);
      console.log(`\nRead the certification links of ${links.changed.length} Library answers again.`);
    });
  } catch (error) {
    console.error(error instanceof Refused ? error.message : `Nothing was written: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  console.log("Done.");
}

void main();
