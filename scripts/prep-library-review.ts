/**
 * `npx tsx scripts/prep-library-review.ts [--dry-run] [--max-jev 3000] [--skip-families] [--skip-facts]`
 *
 * Readies the answer library for its owners' first review (D-051): groups answers to the same
 * question into families around one main answer, and reads every answer's numbers and
 * certification claims against the canonical-facts registry. Jev decides the family pairs and
 * which registry fact a number states, capped per step; both steps cache and resume.
 *
 * Run after `scripts/refine-library.ts` and `scripts/enrich-library.ts`: families read the plain
 * questions the tagging pass writes. `--dry-run` asks Jev nothing: families use cached verdicts
 * only, and the facts check matches numbers by value. Nothing here changes trust status.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import { judge } from "@/lib/ai-gateway/judge";
import { openAppDb } from "@/lib/domain/db";
import { groupFamilies } from "@/lib/library/families";
import { checkLibraryFacts } from "@/lib/library/facts-check";

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "");
}
const has = (name: string) => process.argv.includes(`--${name}`);
const num = (name: string) => (flag(name) !== null ? Number(flag(name)) : undefined);

async function main() {
  const db = openAppDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const dry = has("dry-run");
  const maxJudgeCalls = num("max-jev") ?? 3_000;
  const say = (m: string) => console.log(m);

  if (!has("skip-families")) {
    const f = await groupFamilies(db, dry ? null : { judge: (s, q, o, d) => judge(s, q, o, d) }, { maxJudgeCalls, concurrency: num("concurrency") ?? 8, onProgress: say });
    console.log(`\nFamilies: ${f.considered} answers, ${f.candidates} candidate pairs, ${f.families} families holding ${f.in_families} answers.`);
    console.log(`Jev calls: ${f.judge_calls}${f.failed ? `, ${f.failed} failed` : ""}. Pairs still waiting for Jev: ${f.undecided}.${f.stopped ? " Stopped at the cap; rerun to continue." : ""}`);
    for (const l of f.largest.slice(0, 10)) console.log(`  ${l.size}  ${l.main}`);
  }

  if (!has("skip-facts")) {
    const r = await checkLibraryFacts(db, dry ? null : { judge: (s, q, o) => judge(s, q, o, db) }, { maxJudgeCalls, onProgress: say });
    console.log(`\nFacts: ${r.checked} answers checked (${r.already} unchanged since the last check, ${r.refiltered} read again under newer rules), ${r.flagged} flagged.`);
    console.log(`Contradict the registry: ${r.red}. May not be claimed: ${r.blocked}. Compliance to confirm or older version: ${r.amber}.`);
    console.log(`Jev calls: ${r.judge_calls}.${r.fallback ? " Jev failed at least once; those answers were matched by value." : ""}${r.stopped ? " Stopped at the cap; rerun to continue." : ""}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
