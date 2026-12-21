/**
 * `npx tsx scripts/eval-outline.ts [--live --cap 0.50] [--reads <file.json>]`
 *
 * src/lib/evals/outline-eval.ts: the outline read (AI-TASK-048) over the invented packages in
 * `evals/outline/cases.json`, scored on what the RFP asks TSI to send: the deliverables, and in each the
 * response outline's items, their order, print words and the passages each answer must answer. By
 * default it costs nothing: each read replays from `evals/outline/replays/<prompt hash>.json`.
 *
 * --live --cap <usd>   pays for the reads with no stored output, on the reasoning tier and the provider the
 *                      environment picks, and stores each so the next run replays it. Both flags are required.
 * --reads <file.json>  scores reads made elsewhere instead: a JSON object of reads by case slug.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: replays need no key.
}
import fs from "node:fs";
import { generate } from "@/lib/ai-gateway/gateway";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";
import { newLedger, replayGateway } from "@/lib/evals/extraction-run";
import { loadOutlineCases, OUTLINE_DIR, readCases, runOutlineEval, type OutlineRead } from "@/lib/evals/outline-eval";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const cases = loadOutlineCases();
  const file = opt("reads");
  if (file) {
    const reads = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, OutlineRead>;
    console.log(JSON.stringify(runOutlineEval(cases, (c) => reads[c.slug] ?? null), null, 2));
    return;
  }
  setStreaming(true);
  const live = args.includes("--live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 0.50");
  const ledger = newLedger();
  const read = await readCases(cases, (db) => replayGateway({ dir: OUTLINE_DIR, ledger, db, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined }));
  const score = runOutlineEval(cases, (c) => read.get(c.slug)?.read ?? null);
  const refused = [...read.values()].reduce((a, r) => ({ ids: a.ids + r.refused.ids, parents: a.parents + r.refused.parents }), { ids: 0, parents: 0 });
  console.log(`${ledger.replayed} replayed, ${ledger.called} paid for ($${ledger.spent_usd.toFixed(4)}), ${ledger.missing} not stored.`);
  if (live) for (const [slug, r] of read) console.log(`${slug}: ${(r.ms / 1000).toFixed(1)} s`);
  console.log(JSON.stringify({ ...score, refused }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
