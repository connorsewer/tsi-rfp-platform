/**
 * `npx tsx scripts/export-eval-case.ts --rfp <rfp id> --slug <case folder name>` (on the live site:
 * `railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/export-eval-case.ts --rfp <id> --slug <name> > case.b64`,
 * then on the laptop `base64 -D -i case.b64 | tar -xz -C evals/extraction`; on Linux `base64 -di`).
 *
 * D-450, the bid replay. Writes one extraction eval case for a bid people already worked: the buyer's files
 * requirements are read from, plus addenda, and labels.json from the list people confirmed
 * (`lib/measures/eval-case.ts` says what is kept and what never leaves). The case goes to stdout as one
 * gzipped tar in base64, because a terminal over ssh can change raw bytes; every message goes to stderr.
 * Opens the database read-only, writes nothing to it, and writes its folder only under the system's temp
 * directory, removed at the end.
 */
try {
  process.loadEnvFile?.(".env");
} catch {
  // On the server the variables come from the service, not a file.
}
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Db } from "@/lib/domain/db";
import { ROOT_ON_LIVE_DB, rootOnLiveDb } from "@/lib/domain/db";
import * as schema from "@/lib/domain/schema";
import { evalCase } from "@/lib/measures/eval-case";
import { registerEmailKey } from "@/lib/people/email-sql";

const flag = (name: string) => process.argv.flatMap((a, i) => (a === `--${name}` && process.argv[i + 1] ? [process.argv[i + 1]] : []))[0] ?? null;
const rfp = flag("rfp");
const slug = flag("slug");
if (!rfp || !slug || !/^[a-z0-9-]+$/.test(slug)) {
  console.error("Give --rfp <rfp id> and --slug <case folder name, lowercase letters, digits and dashes>.");
  process.exit(1);
}

const file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
if (rootOnLiveDb(file, process.getuid?.())) {
  console.error(ROOT_ON_LIVE_DB);
  process.exit(1);
}
const sqlite = new Database(file, { readonly: true, fileMustExist: true });
const db = drizzle(registerEmailKey(sqlite), { schema }) as unknown as Db;
const c = evalCase(db, rfp, new Date().toISOString().slice(0, 10));
sqlite.close();
if (!c) {
  console.error("No RFP has that id.");
  process.exit(1);
}
if (!c.files.length) {
  console.error("This RFP has no buyer file that requirements are read from, so there is no case to make.");
  process.exit(1);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "eval-case-"));
try {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir);
  let bytes = 0;
  for (const f of c.files) {
    const to = path.join(dir, path.basename(f.name));
    fs.copyFileSync(f.path, to);
    bytes += fs.statSync(to).size;
  }
  fs.writeFileSync(path.join(dir, "labels.json"), `${JSON.stringify(c.labels, null, 2)}\n`);
  const tgz = execFileSync("tar", ["-czf", "-", "-C", root, slug], { maxBuffer: 512 * 1024 * 1024 });
  process.stdout.write(`${tgz.toString("base64")}\n`);
  console.error(`${slug}: ${c.files.length} files (${(bytes / 1e6).toFixed(1)} MB), ${c.labels.requirements.length} labels.`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
