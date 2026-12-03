/**
 * `npx tsx scripts/eval-sheet-marks.ts [--live --cap 0.10]`
 *
 * D-593 PR C's eval (src/lib/evals/sheet-marks-eval.ts): AI-TASK-055 over the invented rows in `evals/sheet-marks/cases.json`,
 * scored on the exact mark and on over-claims. By default it costs nothing: each read replays from
 * `evals/sheet-marks/replays/<prompt hash>.json`.
 *
 * --live --cap <usd>  pays for the reads with no stored output, on the fast tier, and stores each. Both flags are required.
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
import { loadSheetMarkCases, runSheetMarkEval, SHEET_MARKS_DIR } from "@/lib/evals/sheet-marks-eval";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  setStreaming(true);
  const live = args.includes("--live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 0.10");
  const ledger = newLedger();
  const db = openDb(":memory:");
  const score = await runSheetMarkEval(loadSheetMarkCases(), () => replayGateway({ dir: SHEET_MARKS_DIR, ledger, db, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined }));
  const floors = (JSON.parse(fs.readFileSync("evals/floors.json", "utf8")) as { sheet_marks?: Record<string, number> }).sheet_marks ?? {};
  console.log(`${ledger.replayed} replayed, ${ledger.called} paid for ($${ledger.spent_usd.toFixed(4)}), ${ledger.missing} not stored.`);
  console.log(JSON.stringify({ ...score, floors }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
