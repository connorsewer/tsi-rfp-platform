/**
 * `npx tsx scripts/count-orphans.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-orphans.ts`)
 *
 * Map item 11. Before any table is rebuilt to add a foreign key, counts the id values that key would
 * refuse today: for each id column without one, how many rows hold a value and how many of those
 * point at nothing. Opens the database DATABASE_PATH names read-only, so it runs no migration and
 * writes nothing. Prints one line per column, those with orphans first, then the id columns whose
 * name doesn't say which table they point at.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { countOrphans } from "@/lib/domain/orphans";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const { counts: found, unmapped } = countOrphans(db);
const counts = found.sort((a, b) => b.orphans - a.orphans || a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
db.close();

const bad = counts.filter((c) => c.orphans > 0);
console.log(`${counts.length} id columns without a foreign key; ${bad.length} hold values that point at nothing.`);
for (const c of counts) console.log(`${String(c.orphans).padStart(7)} of ${String(c.rows).padStart(7)}  ${c.table}.${c.column} -> ${c.target}.${c.targetColumn}`);
if (unmapped.length) console.log(`\nNot counted, the table they point at isn't in their name: ${unmapped.map((u) => `${u.table}.${u.column}`).join(", ")}`);
