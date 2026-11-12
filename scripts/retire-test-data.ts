/**
 * D-511. `railway ssh -- npx tsx scripts/retire-test-data.ts [--apply --actor <first.last>]`
 *
 * The first hosted copy was seeded with the UI test data (src/lib/evals/ui-fixture.ts, SEED_FIXTURE_ON_EMPTY).
 * The import of Neil's export retired its Library rows except those the test data had marked reviewed, whose
 * answers stop at 420 characters. This script takes those rows out of use, and puts the two overlay facts
 * (company headcount 10,000+, certifications) in the state the code gives them: approved, kept by the
 * Compliance and legal lead, with no sign-off waiting on someone who has left TSI.
 *
 * Without --apply it writes nothing and prints what it would do. With --apply, under the named person:
 *   - the test rows are archived as one bulk batch, so Undo on the batch puts them back;
 *   - the overlay facts are written as the import writes them (`writeFactRows`), which sets their sign-off text;
 *   - the Compliance and legal lead becomes each overlay fact's keeper (`setFactOwner`, fact.owner_set, undoable).
 * The registry rows the overlay replaced stay in the table; no list shows them (`factsInForce`).
 * The test people, intake items and runs stay: a person reads the list and decides.
 * Env: DATABASE_PATH (default ./data/rfp.sqlite).
 */
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { setFactOwner } from "@/lib/facts/stewardship";
import { bulkTrustDecision } from "@/lib/library/bulk";
import { rawClient } from "@/lib/retrieve/fts";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import { writeFactRows } from "@/lib/retrieve/import";

const TEST_REF = /^row \d+$/;
const TEST_PEOPLE = ["Danielle (Dani) Smathers", "Joanna Budish", "Neil Carter"];
/** Who keeps the overlay facts now that Andrew Budish has left (Connor, 2026-11-12). */
const KEEPER = "Lisa Reese";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}

const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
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
  console.log(`- ${f.label}: ${now ? `"${now.value_text}"` : "not on this database"}`);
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

if (rows.length) {
  const result = bulkTrustDecision(db, {
    ids: rows.map((x) => x.id),
    choice: "archive",
    actor_id: actor!,
    note: `UI test data on live since 2026-09-23 (answers cut at 420 characters); retired by scripts/retire-test-data.ts on ${actor}'s go. The whole copy from Neil's export stays.`,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}
writeFactRows(db, overlay, { actor_id: actor! });
for (const f of overlay) {
  const steward = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, f.fact_id)).get();
  if (steward?.owner_id === keeper.id) {
    console.log(`${f.label}: ${KEEPER} already keeps it.`);
    continue;
  }
  const r = setFactOwner(db, { fact_id: f.fact_id, owner_id: keeper.id, backup_id: steward?.backup_id === keeper.id ? null : (steward?.backup_id ?? null), review_every_days: steward?.review_every_days, actor_id: actor! });
  console.log(`${f.label}: ${r.message}`);
  if (!r.ok) process.exit(1);
}
console.log("Done.");
