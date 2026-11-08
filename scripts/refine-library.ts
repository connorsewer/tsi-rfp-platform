/**
 * `npx tsx scripts/refine-library.ts [--dry-run] [--max-jev 2000] [--concurrency 8]`
 *
 * The refine pass (D-027) over the answer library: flags empty and pointer-only answers, folds
 * duplicates into one canonical answer, and flags answers to the same question that state
 * different facts. The words settle clear duplicates; TypeSafe Jev decides the borderline
 * pairs and the possible conflicts, capped at 2,000 calls per run. Verdicts are cached, so a
 * rerun only asks about pairs whose text changed.
 *
 * `--dry-run` asks Jev nothing: it applies the words and cached verdicts and says how many
 * pairs still wait for Jev. The import runs that same model-free step on its own.
 * Run after the import and before the tagging pass. Nothing here changes trust status.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { judge } from "@/lib/ai-gateway/judge";
import { openAppDb } from "@/lib/domain/db";
import { refineLibrary } from "@/lib/retrieve/refine";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const has = (name: string) => process.argv.includes(`--${name}`);
const num = (name: string) => (flag(name) !== null ? Number(flag(name)) : undefined);

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const dry = has("dry-run");
  const r = await refineLibrary(db, dry ? null : { judge: (state, questions, opts, d) => judge(state, questions, opts, d) }, {
    maxJudgeCalls: num("max-jev") ?? 2_000,
    concurrency: num("concurrency") ?? 8,
    onProgress: (m) => console.log(m),
  });
  console.log(`\n${r.considered} answers checked.`);
  console.log(`Empty: ${r.quality.empty}. Only point elsewhere ("See attached"): ${r.quality.pointer_only}. Carry merge fields like [ClientName]: ${r.quality.placeholder}.`);
  const n = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
  console.log(`${n(r.folded, "duplicate")} folded into ${n(r.clusters, "answer")} (${r.folded_by_jev} decided by Jev).`);
  console.log(`${n(r.conflicts, "pair")} answer the same question with different facts.`);
  console.log(`Jev calls this run: ${r.judge_calls}${r.failed ? `, ${r.failed} failed` : ""}. Pairs still waiting for Jev: ${r.undecided}.`);
  if (r.stopped) console.log(`Stopped at the Jev cap. Rerun to continue.`);
  if (r.examples.folds.length) {
    console.log("\nSome folds:");
    for (const f of r.examples.folds.slice(0, 10)) console.log(`  ${f.duplicate}  ->  ${f.canonical}  (${f.how}, ${f.similarity})`);
  }
  if (r.examples.conflicts.length) {
    console.log("\nSome conflicts to settle:");
    for (const c of r.examples.conflicts.slice(0, 10)) console.log(`  ${c.a}  /  ${c.b}  (${c.probability})`);
  }
  console.log(`Correlation id: ${r.correlation_id}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
