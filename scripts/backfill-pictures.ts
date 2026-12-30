/**
 * `npx tsx scripts/backfill-pictures.ts [--go] [--read] [--limit N] [--max-usd 2]`
 *
 * D-234. The pictures already on the volume (library answers' pictures, D-045, and exhibits' PNG
 * and JPEG versions) get their display copy and, with `--read`, the AI's one read of each.
 * Additive only: it writes `data/display/<sha256>.webp`, `picture_reads` rows and the search
 * index of the answers whose pictures were read. No library entry, exhibit or file is changed.
 *
 * Without `--go` it only counts and estimates, and changes nothing. A person runs it on the live
 * volume (`railway ssh -- npx tsx scripts/backfill-pictures.ts`), once Connor says go. Reads are
 * paid, charged to the system and capped by `--max-usd` (default $2) on top of the spend limits.
 * Rerun to continue after a cap; pictures already read are skipped.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { gateway } from "@/lib/ai-gateway/index";
import { getPrices, getTiers, priceFor } from "@/lib/ai-gateway/settings";
import { openAppDb } from "@/lib/domain/db";
import { picturesOnVolume, planBackfill, runBackfill } from "@/lib/media/backfill";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const has = (name: string) => process.argv.includes(`--${name}`);
const num = (name: string) => (flag(name) !== null ? Number(flag(name)) : undefined);

/** About 1,500 tokens for the picture and 600 for the prompt in, about 300 out. */
const IN_TOKENS = 2_100;
const OUT_TOKENS = 300;

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const pictures = picturesOnVolume(db);
  const plan = planBackfill(db, pictures);
  const tiers = await getTiers(db);
  const price = priceFor(await getPrices(db), tiers.fast.model_id);
  const usd = price ? (plan.to_read * (IN_TOKENS * price.input_per_million_usd + OUT_TOKENS * price.output_per_million_usd)) / 1_000_000 : null;
  const maxUsd = num("max-usd") ?? 2;
  console.log(`${plan.pictures} pictures (${plan.missing} files missing). ${plan.copies_to_make} display copies to make, ${plan.to_read} pictures to read.`);
  console.log(`Reading them on ${tiers.fast.model_id}: ${usd === null ? "unpriced model" : `about $${usd.toFixed(2)}`} (cap $${maxUsd}).`);
  if (!has("go")) {
    console.log("Nothing changed. Add --go to make the display copies, and --read to read the pictures too.");
    return;
  }
  const r = await runBackfill(db, pictures, { gateway, read: has("read"), limit: num("limit"), maxUsd, onProgress: (line) => console.log(line) });
  console.log(`Made ${r.copies} display copies. Read ${r.read} pictures; ${r.failed} couldn't be read; ${r.skipped} skipped.${r.stopped ? ` ${r.stopped}` : ""}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
