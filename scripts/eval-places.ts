/**
 * `npx tsx scripts/eval-places.ts [--live --cap 0.25]`
 *
 * D-248's eval (src/lib/evals/places-eval.ts): AI-TASK-039 over the outlines in `evals/places/cases.json`,
 * scored on where each question's answer goes by the RFP's own words. Each case runs in its own in-memory
 * database. By default it costs nothing: each read replays from `evals/places/replays/<prompt hash>.json`.
 *
 * --live --cap <usd>  pays for the reads with no stored output, on the fast tier and the provider the
 *                     environment picks, and stores each so the next run replays it. Both flags are required.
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
import { loadPlaceCases, PLACES_DIR, runPlacesEval } from "@/lib/evals/places-eval";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  setStreaming(true);
  const live = args.includes("--live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 0.25");
  const ledger = newLedger();
  const score = await runPlacesEval(loadPlaceCases(), (db) => replayGateway({ dir: PLACES_DIR, ledger, db, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined }));
  const floors = (JSON.parse(fs.readFileSync("evals/floors.json", "utf8")) as { places?: Record<string, number> }).places ?? {};
  console.log(`${ledger.replayed} replayed, ${ledger.called} paid for ($${ledger.spent_usd.toFixed(4)}), ${ledger.missing} not stored.`);
  console.log(JSON.stringify({ ...score, floors }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
