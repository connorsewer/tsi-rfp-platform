/**
 * D-511. `npx tsx scripts/retire-test-data.ts [--apply --actor <first.last>]`. On the live copy it runs as node
 * (docs/DEPLOY.md), so the database's -wal and -shm files stay the app's:
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/retire-test-data.ts
 *
 * The first hosted copy was seeded with the UI test data (src/lib/evals/ui-fixture.ts, SEED_FIXTURE_ON_EMPTY).
 * The import of Neil's export retired its Library rows except those the test data had marked reviewed, whose
 * answers stop at 420 characters. This script takes those rows out of use, and puts the two overlay facts
 * (company headcount 10,000+, certifications) in the state the code gives them: approved, kept by the
 * Compliance and legal lead, with no sign-off waiting on someone who has left TSI.
 *
 * Without --apply it writes nothing and prints what it would do, each overlay fact's value, sign-off and keeper
 * now and after. With --apply, on Connor's go, it first copies the database to data/backups/ and, where backups
 * run (the live site), takes a bucket backup; if either fails it stops before writing. Then, in one transaction,
 * under the named person:
 *   - the test rows are archived as one bulk batch, so Undo on the batch puts them back;
 *   - the overlay facts are written as the import writes them (`writeFactRows`), which sets their sign-off text;
 *   - the Compliance and legal lead becomes each overlay fact's keeper (`setFactOwner`, fact.owner_set, undoable).
 * The registry rows the overlay replaced stay in the table; no list shows them (`factsInForce`).
 * The test people, intake items and runs stay: a person reads the list and decides.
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
import { fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { setFactOwner } from "@/lib/facts/stewardship";
import { bulkTrustDecision } from "@/lib/library/bulk";
import { rawClient } from "@/lib/retrieve/fts";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import { writeFactRows } from "@/lib/retrieve/import";
import { registerEmailKey } from "@/lib/people/email-sql";

const TEST_REF = /^row \d+$/;
const TEST_PEOPLE = ["Danielle (Dani) Smathers", "Joanna Budish", "Neil Carter"];
/** Who keeps the overlay facts now that Andrew Budish has left (Connor, 2026-11-12). */
const KEEPER = "Lisa Reese";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const sqlite = new Database(file, { fileMustExist: true });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 10000");
const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;
const raw = rawClient(db);
const apply = process.argv.includes("--apply");
const actor = flag("actor");
if (apply && !actor) {
  console.error("--apply needs --actor <first.last>: the person whose go this is.");
  process.exit(1);
}

// 1. Test rows still in use.
const retired = new Set<string>(RETIRED_TRUST);
const rows = (
  raw
    .prepare(`SELECT content_item_id id, title, trust_status t, approver_id ap, length(content_text_or_reference) n, origin_ref r FROM content_items WHERE origin = 'responsive_export'`)
    .all() as Array<{ id: string; title: string; t: string; ap: string | null; n: number; r: string | null }>
).filter((x) => TEST_REF.test(x.r ?? "") && !retired.has(x.t));
const cites = new Map<string, number>();
for (const r of raw.prepare(`SELECT source_content_item_ids s FROM response_items`).all() as Array<{ s: string | null }>) {
  let ids: string[] = [];
  try {
    ids = JSON.parse(r.s || "[]");
  } catch {
    continue;
  }
  for (const id of new Set(ids)) cites.set(id, (cites.get(id) ?? 0) + 1);
}
const whole = raw.prepare(
  `SELECT content_item_id id, title FROM content_items WHERE origin = 'responsive_export' AND origin_ref NOT LIKE 'row %' AND trust_status NOT IN (${RETIRED_TRUST.map(() => "?").join(",")}) AND substr(content_text_or_reference, 1, 200) = (SELECT substr(content_text_or_reference, 1, 200) FROM content_items WHERE content_item_id = ?) LIMIT 1`,
);
console.log(`Test rows still in use in the Library: ${rows.length}`);
for (const x of rows) {
  const w = whole.get(...RETIRED_TRUST, x.id) as { id: string; title: string } | undefined;
  console.log(`- ${x.id} [${x.t}${x.ap ? `, approver ${x.ap}` : ""}] ${x.n} characters, cited by ${cites.get(x.id) ?? 0} answers: ${x.title.slice(0, 80)}`);
  console.log(`  whole copy from the export: ${w ? `${w.id} ${w.title.slice(0, 80)}` : "none found by its first 200 characters"}`);
}

// 2. The overlay facts.
const keepers = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.name, KEEPER)).all();
const keeper = keepers.length === 1 ? keepers[0] : null;
const overlay = demoOverlayRows();
console.log(`\nOverlay facts (keeper to be ${KEEPER}${keeper ? `, ${keeper.id}` : keepers.length ? `: ${keepers.length} people have this name` : ": not in the directory"}):`);
for (const f of overlay) {
  const now = db.select().from(facts_registry).where(eq(facts_registry.fact_id, f.fact_id)).get();
  const steward = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, f.fact_id)).get();
  console.log(`- ${f.label}: ${now ? "" : "not on this database yet"}`);
  console.log(`  value: "${now?.value_text ?? ""}" -> "${f.value_text}"${now && now.value_text !== f.value_text ? "  (CHANGES)" : ""}`);
  console.log(`  sign-off: "${now?.governance ?? ""}" -> "${f.governance}"`);
  console.log(`  keeper: ${steward?.owner_id ?? "nobody"} -> ${keeper?.id ?? "?"}`);
}
const people_ = raw.prepare(`SELECT person_id, name FROM people WHERE name IN (${TEST_PEOPLE.map(() => "?").join(",")})`).all(...TEST_PEOPLE);
console.log(`\nTest people (left for a person to decide): ${JSON.stringify(people_)}`);

if (!apply) {
  console.log("\nDry run: nothing written. Add --apply --actor <first.last> to do the above.");
  process.exit(0);
}
if (!keeper) {
  console.error(`\nNothing written: ${KEEPER} has to be exactly one person in the directory.`);
  process.exit(1);
}

async function backUp() {
  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-retire-test-data-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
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
      const b = await backupNow(db, { actor_type: "user", actor_id: actor! });
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }
}

/** Thrown inside the transaction so a failed step rolls back every step before it. */
class Stop extends Error {}

async function write() {
  await backUp();
  try {
    db.transaction(() => {
      if (rows.length) {
        const result = bulkTrustDecision(db, {
          ids: rows.map((x) => x.id),
          choice: "archive",
          actor_id: actor!,
          note: `UI test data on live since 2026-09-23 (answers cut at 420 characters); retired by scripts/retire-test-data.ts on ${actor}'s go. The whole copy from Neil's export stays.`,
        });
        console.log(JSON.stringify(result, null, 2));
        if (!result.ok) throw new Stop("The archive step failed.");
      }
      writeFactRows(db, overlay, { actor_id: actor! });
      for (const f of overlay) {
        const steward = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, f.fact_id)).get();
        if (steward?.owner_id === keeper!.id) {
          console.log(`${f.label}: ${KEEPER} already keeps it.`);
          continue;
        }
        const r = setFactOwner(db, { fact_id: f.fact_id, owner_id: keeper!.id, backup_id: steward?.backup_id === keeper!.id ? null : (steward?.backup_id ?? null), review_every_days: steward?.review_every_days, actor_id: actor! });
        console.log(`${f.label}: ${r.message}`);
        if (!r.ok) throw new Stop(`Setting the keeper of ${f.label} failed.`);
      }
    });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)} Nothing was written: every step was rolled back.`);
    process.exit(1);
  }
  console.log("Done.");
}

void write();
