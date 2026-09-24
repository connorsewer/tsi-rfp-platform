/**
 * `npx tsx scripts/pack-hosted-data.ts`
 *
 * Packs the laptop's data for the hosted copy (docs/DEPLOY.md): a consistent snapshot of
 * the db (safe while the dev server runs) plus the uploaded package, intake and library files, as
 * data/hosted-data.tar.gz. Upload that file to the host's /app/data volume and restart;
 * scripts/start-hosted.sh unpacks it on boot.
 *
 * The live db is only read. In the copy, the spend window starts now, so laptop spend
 * doesn't count against the hosted ceiling (the ceiling itself comes from the host's env).
 * Env: DATABASE_PATH picks the db; PACK_DATA_DIR the folder holding packages, intake and
 * library (default ./data), for a library built somewhere else, like the clean room.
 */
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { openDb } from "@/lib/domain/db";
import { setSpendWindowStart } from "@/lib/ai-gateway/settings";

async function main() {
  const source = process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  if (!fs.existsSync(source)) throw new Error(`No database at ${source}.`);

  const stage = path.join("data", ".hosted-pack");
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const copy = path.join(stage, "hosted.sqlite");

  const live = new Database(source, { readonly: true });
  await live.backup(copy);
  live.close();

  const db = openDb(copy);
  await setSpendWindowStart(new Date().toISOString(), db);
  // openDb turns on WAL; fold the write back into the file so the tarball carries it.
  db.$client.pragma("journal_mode = DELETE");
  db.$client.close();

  const out = path.join("data", "hosted-data.tar.gz");
  const dataDir = path.resolve(process.env.PACK_DATA_DIR ?? "data");
  const folders = ["packages", "intake", "library"].filter((d) => fs.existsSync(path.join(dataDir, d)));
  // A trailing -C with nothing after it is an error, so the folders' -C comes only with folders.
  execFileSync("tar", ["czf", out, "-C", stage, "hosted.sqlite", ...(folders.length ? ["-C", dataDir, ...folders] : [])]);
  fs.rmSync(stage, { recursive: true, force: true });

  const mb = (fs.statSync(out).size / 1_048_576).toFixed(1);
  console.log(`Wrote ${out} (${mb} MB): the database${folders.length ? ` plus ${folders.join(" and ")}` : ""}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
