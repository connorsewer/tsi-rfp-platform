/**
 * `npx tsx scripts/eval-judge.ts [--n 20] [--pairs file.jsonl] [--out dir]`
 *
 * AI plan phase 2. Measures the sentence check: reads pairs of (sentence, source passage) with
 * the same Jev question the check asks, and reports how often Jev agrees with the right answer,
 * how many contradicted sentences it flags red, and how many sound ones it wrongly flags.
 *
 * Without `--pairs` it builds `--n` pairs of each kind from the library (answers known by
 * construction) and writes them to `<out>/judge-pairs.jsonl`, so a person can correct or extend
 * them and pass the file back with `--pairs`. Jev calls only, about 3n of them; a repeat reuses
 * stored reads. Reads the library, writes nothing to it except the ai_runs log.
 * Env: DATABASE_PATH overrides the sqlite file (default ./data/rfp.sqlite).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key must already be in the environment.
}
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { notInArray } from "drizzle-orm";
import { policy } from "@/config/policy";
import { judge } from "@/lib/ai-gateway/judge";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { buildPairs, readPairs, scoreReads, type EvalPair } from "@/lib/evals/judge-eval";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { plainText } from "@/lib/text/rich";

const flag = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

async function main() {
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const out = flag("out") ?? "./data/evals";
  fs.mkdirSync(out, { recursive: true });

  let pairs: EvalPair[];
  const file = flag("pairs");
  if (file) {
    pairs = fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as EvalPair);
  } else {
    const rows = db.select().from(content_items).where(notInArray(content_items.trust_status, [...RETIRED_TRUST])).all();
    pairs = buildPairs(rows.map((r) => ({ id: r.content_item_id, text: plainText(r.content_text_or_reference) })), Number(flag("n") ?? 20));
    fs.writeFileSync(path.join(out, "judge-pairs.jsonl"), pairs.map((p) => JSON.stringify(p)).join("\n") + "\n");
  }
  console.log(`${pairs.length} pairs${file ? ` from ${file}` : " built from the library"}.`);

  const reads = await readPairs({ judge: (state, questions, opts) => judge(state, questions, opts, db) }, pairs, {
    correlation_id: `eval-judge-${randomUUID()}`,
    accept: policy.drafting.citation_check_accept.value,
  });
  const score = scoreReads(reads);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(out, `judge-eval-${stamp}.json`), JSON.stringify({ score, reads }, null, 2));

  console.log(`Agreement ${pct(score.agreement)} · red on contradictions ${pct(score.red_recall)} · wrong reds ${pct(score.false_red)} · green on supported ${pct(score.green_recall)}`);
  console.log(`Failed ${score.failed}, read without Jev ${score.stand_in}.`);
  for (const [expected, row] of Object.entries(score.confusion)) console.log(`  ${expected.padEnd(13)} ${JSON.stringify(row)}`);
  for (const r of reads.filter((r) => r.choice && r.choice !== r.expected).slice(0, 8)) {
    console.log(`  MISS ${r.expected} read as ${r.choice} (${r.probability?.toFixed(2)}): ${r.claim.slice(0, 120)}`);
  }
}

main();
