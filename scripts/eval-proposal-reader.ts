/**
 * `npx tsx scripts/eval-proposal-reader.ts [--live --cap 0.75]`
 *
 * D-552's eval (src/lib/evals/proposal-reader-eval.ts): the AI reader of proposals TSI sent (AI-TASK-053)
 * over the made-up files in `evals/proposal-reader/cases.json`. By default it costs nothing: each call
 * replays from `evals/proposal-reader/replays/<prompt hash>.json`.
 *
 * --live --cap <usd>  pays for the calls with no stored output and stores each, so the next run replays it.
 *                     Both flags are required.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: replays need no key.
}
import fs from "node:fs";
import { generate } from "@/lib/ai-gateway/gateway";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";
import { openDb } from "@/lib/domain/db";
import { newLedger, replayGateway } from "@/lib/evals/extraction-run";
import { loadProposalReaderCases, PROPOSAL_READER_DIR, runProposalReaderEval } from "@/lib/evals/proposal-reader-eval";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  setStreaming(true);
  const live = args.includes("--live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 0.75");
  const ledger = newLedger();
  const db = openDb(":memory:");
  const gateway = replayGateway({ dir: PROPOSAL_READER_DIR, ledger, db, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined });
  const score = await runProposalReaderEval(loadProposalReaderCases(), gateway, () => ledger.missing + ledger.over_cap);
  const floors = (JSON.parse(fs.readFileSync("evals/floors.json", "utf8")) as { proposal_reader?: Record<string, number> }).proposal_reader ?? {};
  console.log(`${ledger.replayed} replayed, ${ledger.called} paid for ($${ledger.spent_usd.toFixed(4)}), ${ledger.missing} not stored, about $${ledger.estimate_usd.toFixed(4)} to record them.`);
  console.log(JSON.stringify({ ...score, floors }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
