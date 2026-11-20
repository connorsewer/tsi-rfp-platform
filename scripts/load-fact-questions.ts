/**
 * D-513. `npx tsx scripts/load-fact-questions.ts <file.csv ...|-> [--apply --actor <first.last>]`. On the live copy it
 * runs as node (docs/DEPLOY.md), with the CSV on standard input, so the database's -wal and -shm files stay the app's
 * and the client's data never sits on the volume:
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/load-fact-questions.ts - < all.csv
 *
 * Each row is a fact read in TSI's sent bids (the D-512 backtest's facts-to-confirm lists): department, fact,
 * value_to_use, values_disagree, why, bids, in_signet_facts, values_seen, also_listed_as. Each becomes one question on
 * Facts for its department (`planQuestions`, `loadQuestions`). Nothing reaches a draft until a person answers it.
 *
 * Without --apply it writes nothing and prints what it would do: each question with its suggested value, the rows it
 * skips and why (already a fact, open, answered or dismissed before), any value the certification check flags, and who is
 * in each department, with one line naming the departments nobody is in. With --apply, on Connor's go, it first copies
 * the database to data/backups/ and, where backups run (the live site), takes a bucket backup; if either fails it stops
 * before writing. Then it writes every question in one transaction, under the named person. Running it again adds
 * nothing it added before, and never brings back a question someone dismissed.
 * It opens the database without running migrations, so migration 0110 must be live first. Env: DATABASE_PATH
 * (default ./data/rfp.sqlite).
 */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { backupNow, backupOn } from "@/lib/backup/backup";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { loadQuestions, planQuestions, SKIP_WORDS, type QuestionInput } from "@/lib/facts/questions";
import { parseCsv } from "@/lib/portals/csv";

/** The department names the lists use, by the key the seeded departments carry. */
const KEYS: Record<string, string> = { finance: "finance", "compliance and legal": "compliance", compliance: "compliance", hr: "hr", it: "it", other: "other" };

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}

const apply = process.argv.includes("--apply");
const actor = flag("actor");
if (apply && !actor) {
  console.error("--apply needs --actor <first.last>: the person whose go this is.");
  process.exit(1);
}
const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--actor");
if (!files.length) {
  console.error("Name the CSV files, or - to read one from standard input.");
  process.exit(1);
}

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}

const split = (s: string | undefined, by: RegExp) => (s ?? "").split(by).map((x) => x.trim()).filter(Boolean);
const rows: QuestionInput[] = [];
const known: Array<{ label: string; as: string }> = [];
for (const f of files) {
  const text = f === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(f, "utf8");
  for (const r of parseCsv(text)) {
    const label = (r.fact ?? "").trim();
    if (!label) continue;
    const key = KEYS[(r.department ?? "").trim().toLowerCase()];
    if (!key) {
      console.error(`"${label}" names a department the script does not know: "${r.department}". Nothing was written.`);
      process.exit(1);
    }
    if ((r.in_signet_facts ?? "").trim()) {
      known.push({ label, as: r.in_signet_facts!.trim() });
      continue;
    }
    rows.push({
      department_key: key,
      label,
      value_text: (r.value_to_use ?? "").trim(),
      bids: Number.parseInt(r.bids ?? "0", 10) || 0,
      differ: /^yes$/i.test((r.values_disagree ?? "").trim()),
      why: (r.why ?? "").trim() || null,
      seen: split(r.values_seen, /\s+\|\s+/),
      also: split(r.also_listed_as, /;\s*/),
    });
  }
}

const sqlite = new Database(file, { fileMustExist: true });
sqlite.pragma("foreign_keys = ON");
sqlite.pragma("busy_timeout = 10000");
const db = drizzle(sqlite, { schema }) as unknown as Db;

const planned = planQuestions(db, rows);
if (!planned.ok) {
  console.error(`${planned.message} Nothing was written.`);
  process.exit(1);
}
const { plan } = planned;

console.log(`${rows.length + known.length} rows read. ${plan.load.length} questions to load, ${plan.skipped.length + known.length} skipped.\n`);
for (const d of plan.departments) {
  console.log(`${d.name}: ${d.questions} ${d.questions === 1 ? "question" : "questions"}. In the department: ${d.members.length ? d.members.join(", ") : "nobody yet"}.`);
  for (const q of plan.load.filter((x) => x.department_key === d.key)) {
    console.log(`  - ${q.label}: ${q.value_text || "(no suggested value)"}  [${q.bids} bids${q.differ ? ", values differ" : ""}]${q.flag ? `\n      FLAGGED: ${q.flag}` : ""}`);
  }
}
const empty = plan.departments.filter((d) => !d.members.length).map((d) => d.name);
console.log(`\n${empty.length ? `Nobody is in ${empty.join(", ")} yet. Their questions still load and wait; add who keeps them on People.` : "Every department with a question has someone in it."}`);
if (known.length || plan.skipped.length) {
  console.log("\nSkipped:");
  for (const k of known) console.log(`  - ${k.label}: already a fact (${k.as})`);
  for (const s of plan.skipped) console.log(`  - ${s.label}: ${SKIP_WORDS[s.why]}`);
}
const flagged = plan.load.filter((q) => q.flag).length;
if (flagged) console.log(`\n${flagged} suggested ${flagged === 1 ? "value is" : "values are"} flagged by the certification check. They load as they are, marked, for the keeper to decide.`);

async function backUp() {
  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-load-fact-questions-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  const size = fs.statSync(path.resolve(file)).size;
  const disk = fs.statfsSync(path.dirname(copy));
  if (disk.bavail * disk.bsize < size * 2) {
    console.error(`The volume has ${Math.round((disk.bavail * disk.bsize) / 1e6)} MB free and the database is ${Math.round(size / 1e6)} MB, too little room for a safe copy. Nothing was written.`);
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

async function main() {
  if (!apply) {
    console.log("\nDry run: nothing was written. Run again with --apply --actor <first.last> on Connor's go.");
    return;
  }
  if (!plan.load.length) {
    console.log("\nNothing to load.");
    return;
  }
  await backUp();
  const batch = `load-fact-questions-${randomUUID()}`;
  const n = loadQuestions(db, { actor_id: actor!, correlation_id: batch, via: "button" }, plan);
  console.log(`\nLoaded ${n} ${n === 1 ? "question" : "questions"} under ${actor} (batch ${batch}). They wait on Library › Facts.`);
}

main().finally(() => sqlite.close());
