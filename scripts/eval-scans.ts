/**
 * `npx tsx scripts/eval-scans.ts`
 *
 * Parsing step 4's eval (src/lib/evals/scan-eval.ts): scanned pages made from the FAU ITN, read back with the
 * app's reader and engine. Spends nothing and needs no key. Prints each number beside its floor in `evals/floors.json`.
 */
import { runScanEval } from "@/lib/evals/scan-eval";

runScanEval()
  .then((s) => {
    console.log(JSON.stringify(s, null, 2));
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
