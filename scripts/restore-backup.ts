/**
 * Restores a nightly backup from the storage bucket (D-165, docs/DEPLOY.md "Backups").
 *
 *   railway ssh -- npx tsx scripts/restore-backup.ts list
 *   railway ssh -- npx tsx scripts/restore-backup.ts restore            # the newest
 *   railway ssh -- npx tsx scripts/restore-backup.ts restore 2026-10-01 # one night
 *   railway redeploy
 *
 * restore only downloads the backup to data/hosted-data.tar.gz and checks it reads whole. The
 * site keeps running on its current data until the restart, when scripts/start-hosted.sh sets
 * the current database aside in data/backups (never deletes it) and unpacks the backup.
 * Reads the bucket's variables from the service, as the app does.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { latestKey, PREFIX } from "@/lib/backup/backup";
import { bucketConfig, getFile, list } from "@/lib/backup/s3";

async function main() {
  const [command, day] = process.argv.slice(2);
  const cfg = bucketConfig();
  if (!cfg) throw new Error("No backup bucket is set up: BUCKET, ENDPOINT, ACCESS_KEY_ID and SECRET_ACCESS_KEY (or their AWS_ preset names) must be on the service.");

  if (command === "list") {
    const objects = (await list(cfg, PREFIX)).sort((a, b) => a.key.localeCompare(b.key));
    if (!objects.length) return console.log("The bucket holds no backup yet.");
    for (const o of objects) console.log(`${o.key.slice(PREFIX.length)}  ${(o.size / 1024 / 1024).toFixed(1)} MB`);
    return;
  }

  if (command !== "restore") throw new Error("Say list, or restore [YYYY-MM-DD].");
  const key = day ? `${PREFIX}${day}.tar.gz` : await latestKey(cfg);
  if (!key) throw new Error("The bucket holds no backup yet.");
  const dest = path.resolve("data", "hosted-data.tar.gz");
  const part = `${dest}.part`;
  console.log(`Downloading ${key}.`);
  await getFile(cfg, key, part);
  // A cut-off download must never reach the name start-hosted.sh restores.
  execFileSync("tar", ["tzf", part], { stdio: "ignore" });
  fs.renameSync(part, dest);
  console.log(`Ready: ${dest} (${(fs.statSync(dest).size / 1024 / 1024).toFixed(1)} MB). Restart the service (railway redeploy) to restore it. The current database is set aside in data/backups, not deleted.`);
}

main().catch((err) => {
  fs.rmSync(path.resolve("data", "hosted-data.tar.gz.part"), { force: true });
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
