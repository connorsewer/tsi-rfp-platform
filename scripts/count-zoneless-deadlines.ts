/**
 * `npx tsx scripts/count-zoneless-deadlines.ts` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/count-zoneless-deadlines.ts`)
 *
 * Primitive obsession PR 3, before any read changes: for each stored due time (an RFP's deadline, a decision due, a task,
 * a milestone, an expert or department ask), how many rows are a bare day or a clock time with no zone, and where each
 * one reads today (on the server, and in a browser on TSI's Eastern clock) and after. A repair, if one follows, would write
 * the "after" reading, which is the moment the header already shows today. Opens the database DATABASE_PATH names read-only, so it runs no migration and writes nothing.
 * Prints ids, stored values and the two readings, never names or answers.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { countZonelessDues } from "@/lib/time/zoneless-count";

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
const db = new Database(file, { readonly: true, fileMustExist: true });
const counts = countZonelessDues(db);
db.close();

const moved = counts.reduce((n, c) => n + c.moved.length, 0);
console.log(`Server clock: ${Intl.DateTimeFormat().resolvedOptions().timeZone}. ${moved} stored due times would read differently; the rest have a zone.`);
for (const c of counts) {
  if (c.missing) {
    console.log(`\n${c.table}.${c.column}: not on this database.`);
    continue;
  }
  const { instant, wall_clock, bare_day, unreadable } = c.counts;
  console.log(`\n${c.table}.${c.column}: ${c.rows} rows. With a zone ${instant}, clock time with no zone ${wall_clock}, bare day ${bare_day}, unreadable ${unreadable}.`);
  for (const m of c.moved.slice(0, 50)) {
    const shift = m.hours === null ? "" : ` (${m.hours > 0 ? "+" : ""}${Math.round(m.hours * 10) / 10} h)`;
    console.log(`  ${m.id}  "${m.value}"  zone ${m.zone ?? "none (TSI's)"}  reads now: server ${m.now ?? "nothing"}, browser on Eastern ${m.browser ?? "nothing"}  after ${m.after ?? "nothing"}${shift}`);
  }
  if (c.moved.length > 50) console.log(`  ...and ${c.moved.length - 50} more.`);
}
