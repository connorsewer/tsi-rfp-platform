/**
 * `npx tsx scripts/fill-lost-letters.ts [--apply] [--actor <your People id, e.g. connor.laughlin>]`
 *
 * D-310. Puts back the letters some PDFs lost in RFP words read before the reader filled them
 * ("informa�on" → "information"; `lib/text/lost-letters-fix.ts` says what it changes and what it leaves
 * alone).
 *
 * - Without `--apply` it lists, for every RFP, how many questions, passages, page texts and fields it
 *   would change, sample words before and after, and the words it would leave with their gap. It writes
 *   nothing.
 * - With `--apply` it first copies the database to data/backups/ (kept, never deleted: check the volume
 *   has room for one more copy of the database) and, where backups run (the live site), takes a bucket
 *   backup as Settings › System's Back up now does. If either fails it stops before writing. Then it
 *   writes every change in one transaction, with one `requirements.lost_letters_filled` event per RFP,
 *   and counts again.
 *
 * Running it again finds nothing to write: only the words it left unsure. No model is called. It opens the database
 * without running migrations. On the live copy it runs as node (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/fill-lost-letters.ts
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
import { applyLostLetters, planLostLetters, planRows, tableCounts, type LostLettersPlan } from "@/lib/text/lost-letters-fix";
import { registerEmailKey } from "@/lib/people/email-sql";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const named = flag("actor");
const actor = named ? { actor_type: "user" as const, actor_id: named } : { actor_type: "system" as const, actor_id: "scripts.fillLostLetters" };

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** The gap as the report prints it: a visible mark a terminal shows. */
const shown = (w: string) => w.replace(/\uFFFD/g, "□");

function report(sqlite: Database.Database, plan: LostLettersPlan): string[] {
  const names = new Map((sqlite.prepare(`SELECT rfp_id, rfp_name FROM rfp_opportunities`).all() as Array<{ rfp_id: string; rfp_name: string }>).map((r) => [r.rfp_id, r.rfp_name]));
  const out: string[] = [];
  if (!plan.rfps.length) out.push("No stored RFP words hold a lost letter.");
  else {
    const rows = plan.rfps.flatMap((r) => r.rows);
    const t = tableCounts(rows);
    out.push(
      `${plan.rfps.length === 1 ? "1 RFP holds" : `${plan.rfps.length} RFPs hold`} them. To fill: ${n(t.requirements, "question")}, ${n(t.document_passages, "passage")}, ${n(t.document_chunks, "page text", "page texts")}, ${n(t.extracted_fields, "field")}.`,
      "",
    );
    for (const r of plan.rfps) {
      const c = tableCounts(r.rows);
      const all = [...r.filled].sort((a, b) => b[1].n - a[1].n);
      const words = all.filter(([from]) => from.includes("\uFFFD"));
      const tt = all.filter(([from]) => !from.includes("\uFFFD"));
      const uses = (ws: typeof all) => ws.reduce((k, [, w]) => k + w.n, 0);
      const list = (ws: typeof all) => `${ws.slice(0, 25).map(([from, w]) => `${shown(from)} → ${w.to} (${w.n})`).join(", ")}${ws.length > 25 ? `, and ${ws.length - 25} more` : ""}`;
      out.push(`## ${names.get(r.rfp_id) ?? "(no name)"} (${r.rfp_id})`);
      out.push(`- Rows to change: ${n(c.requirements, "question")}, ${n(c.document_passages, "passage")}, ${n(c.document_chunks, "page text", "page texts")}, ${n(c.extracted_fields, "field")}.`);
      out.push(`- ${apply ? "Gaps filled" : "Gaps to fill"}: ${n(words.length, "different word")}, ${n(uses(words), "time")} in all.`);
      if (words.length) out.push(`  Before → after (times): ${list(words)}`);
      out.push(`- Words with one "t" where the file has "tt" (${apply ? "fixed" : "to fix"}): ${n(tt.length, "different word")}, ${n(uses(tt), "time")} in all.`);
      if (tt.length) out.push(`  Before → after (times): ${list(tt)}`);
      const unsure = [...r.unsure].sort((a, b) => b[1] - a[1]);
      out.push(unsure.length ? `- Not filled (more than one possible word, or none): ${unsure.slice(0, 25).map(([w, k]) => `${shown(w)} (${k})`).join(", ")}${unsure.length > 25 ? `, and ${unsure.length - 25} more` : ""}` : "- Not filled (more than one possible word, or none): none.");
      out.push("");
    }
  }
  out.push(`Not changed: ${n(plan.untouched.answers, "answer version")} and ${n(plan.untouched.library, "library entry", "library entries")} also have a lost letter.`);
  return out;
}

async function main() {
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) {
    console.error(ROOT_ON_LIVE_DB);
    process.exit(1);
  }
  const sqlite = new Database(file, { fileMustExist: true, readonly: !apply });
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;

  const plan = planLostLetters(sqlite);
  console.log([`# Lost letters in RFP words${apply ? "" : " (count only: nothing written)"}`, "", ...report(sqlite, plan)].join("\n"));
  if (!planRows(plan)) return console.log("\nNothing to do.");
  if (!apply) return console.log(`\nRun again with --apply to fill ${n(planRows(plan), "row")}. It backs up first.`);

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-d310-lost-letters-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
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
      const b = await backupNow(db, actor);
      console.log(`Bucket backup taken: ${b.key}.`);
    } catch (error) {
      console.error(`The bucket backup failed, so nothing was written: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  } else console.log("Backups don't run on this copy; the copy above is the backup.");

  const { written, skipped } = applyLostLetters(db, sqlite, plan, actor);
  const left = planRows(planLostLetters(sqlite));
  console.log(`Done: ${n(written, "row")} filled${skipped ? `, ${skipped} skipped because they changed since the count` : ""}. ${left ? `${left} could still be filled.` : "None left to fill."}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
