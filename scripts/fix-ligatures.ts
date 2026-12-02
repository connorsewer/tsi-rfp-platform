/**
 * `npx tsx scripts/fix-ligatures.ts [--apply] [--actor <your People id, e.g. connor.laughlin>]`
 *
 * D-281. Cleans the "documentaƟon" letters out of RFP words read before D-260
 * (`lib/text/ligature-fix.ts` says what it changes and what it leaves alone).
 *
 * - Without `--apply` it lists, per RFP, how many questions, passages and fields hold the lookalike
 *   letters and which words change. It writes nothing.
 * - With `--apply` it first copies the database to data/backups/ (kept, never deleted: check the
 *   volume has room for one more copy of the database) and, where
 *   backups run (the live site), takes a bucket backup as Settings › System's Back up now does. If
 *   either fails it stops before writing. Then it writes every change in one transaction, with one
 *   `requirements.ligatures_fixed` event per RFP, and counts again.
 *
 * Running it again finds nothing to do. No model is called. It opens the database without running
 * migrations. On the live copy it runs as node (docs/DEPLOY.md):
 *   railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/fix-ligatures.ts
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
import { applyLigatureFix, byRfp, planLigatureFix, planSize, type LigaturePlan } from "@/lib/text/ligature-fix";
import { registerEmailKey } from "@/lib/people/email-sql";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const apply = process.argv.includes("--apply");
const named = flag("actor");
const actor = named ? { actor_type: "user" as const, actor_id: named } : { actor_type: "system" as const, actor_id: "scripts.fixLigatures" };

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

function report(sqlite: Database.Database, plan: LigaturePlan): string[] {
  const names = new Map((sqlite.prepare(`SELECT rfp_id, rfp_name FROM rfp_opportunities`).all() as Array<{ rfp_id: string; rfp_name: string }>).map((r) => [r.rfp_id, r.rfp_name]));
  const out: string[] = [];
  const per = byRfp(plan);
  if (!per.size) out.push("No stored RFP words hold the lookalike letters.");
  else {
    out.push(`${per.size === 1 ? "1 RFP holds" : `${per.size} RFPs hold`} them: ${n(plan.requirements.length, "question")}, ${n(plan.passages.length, "passage")}, ${n(plan.chunks.length, "page text", "page texts")}, ${n(plan.fields.length, "field")}.`, "");
    for (const [rfp_id, c] of per) {
      out.push(`- ${names.get(rfp_id) ?? "(no name)"} (${rfp_id}): ${n(c.requirements, "question")}, ${n(c.passages, "passage")}, ${n(c.chunks, "page text", "page texts")}, ${n(c.fields, "field")}.`);
      out.push(`  ${[...c.words].slice(0, 15).join(", ")}${c.words.size > 15 ? `, and ${c.words.size - 15} more` : ""}`);
    }
  }
  out.push("", `Left alone: ${n(plan.untouched.answers, "answer version")} and ${n(plan.untouched.library, "library entry", "library entries")} hold the letters too.`);
  return out;
}

async function main() {
  const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (rootOnLiveDb(file, process.getuid?.())) {
    console.error(ROOT_ON_LIVE_DB);
    process.exit(1);
  }
  const sqlite = new Database(file, { fileMustExist: true });
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 10000");
  const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;

  const plan = planLigatureFix(sqlite);
  console.log([`# Lookalike letters in RFP words${apply ? "" : " (count only: nothing written)"}`, "", ...report(sqlite, plan)].join("\n"));
  if (!planSize(plan)) return console.log("\nNothing to do.");
  if (!apply) return console.log(`\nRun again with --apply to fix ${n(planSize(plan), "row")}. It backs up first.`);

  const copy = path.join(path.dirname(path.resolve(file)), "backups", `before-d281-ligatures-${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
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

  const { written, skipped } = applyLigatureFix(db, sqlite, plan, actor);
  const left = planSize(planLigatureFix(sqlite));
  console.log(`Done: ${n(written, "row")} fixed${skipped ? `, ${skipped} skipped because they changed since the count` : ""}. ${left ? `${left} still hold the letters.` : "None left."}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
