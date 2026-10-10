/**
 * `npx tsx scripts/eval-judge.ts [--pairs data/evals/judge-labels.csv] [--n 20] [--out dir]`
 *
 * AI plan phase 2. Measures the sentence check: reads pairs of (sentence, source passage) with
 * the same Jev question the check asks, and reports how often Jev agrees with the right answer,
 * how many contradicted sentences it flags red, how many sound ones it wrongly flags, and how many
 * unsupported ones it wrongly shows green.
 *
 * Which pairs, in order:
 * 1. `--pairs <file>`: a labeled sheet (.csv, from scripts/sample-judge-pairs.ts) or JSON lines.
 * 2. `<out>/judge-labels.csv` when it exists and has labeled rows: Connor's set.
 * 3. Otherwise `--n` pairs of each kind built from the library (answers known by construction),
 *    written to `<out>/judge-pairs.jsonl` so they can be corrected and passed back with `--pairs`.
 * Rows with `supported` still blank are skipped and counted.
 *
 * Jev calls only, one per pair; a repeat reuses stored reads. Reads the library, writes nothing to
 * it except the ai_runs log. The reads go to `<out>/judge-eval-<time>.json`, which
 * scripts/eval-policy-lines.ts reads. Env: DATABASE_PATH overrides the sqlite file.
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
import { readLabeledPairs } from "@/lib/evals/judge-labels";
import { RETIRED_TRUST } from "@/lib/library/cleanup";
import { plainText } from "@/lib/text/rich";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";

const flag = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

async function main() {
  // Recordings go through the streamed transport wherever they are made, so a cloud proxy's 30-second
  // limit never decides what is recorded (lib/ai-gateway/stream-fetch.ts).
  setStreaming(true);
  const db = openDb(process.env.DATABASE_PATH ?? "./data/rfp.sqlite");
  const out = flag("out") ?? "./data/evals";
  fs.mkdirSync(out, { recursive: true });

  let pairs: EvalPair[] = [];
  let from = "";
  const labels = flag("pairs") ?? path.join(out, "judge-labels.csv");
  if (flag("pairs") || fs.existsSync(labels)) {
    const read = readLabeledPairs(fs.readFileSync(labels, "utf8"), labels);
    for (const p of read.problems) console.log(`  skipped ${p}`);
    if (read.unlabeled) console.log(`${read.unlabeled} rows in ${labels} have no label yet and are skipped.`);
    pairs = read.pairs;
    from = ` labeled in ${labels}`;
  }
  if (!pairs.length) {
    if (flag("pairs")) throw new Error(`${labels} has no labeled rows.`);
    const rows = db.select().from(content_items).where(notInArray(content_items.trust_status, [...RETIRED_TRUST])).all();
    pairs = buildPairs(rows.map((r) => ({ id: r.content_item_id, text: plainText(r.content_text_or_reference) })), Number(flag("n") ?? 20));
    fs.writeFileSync(path.join(out, "judge-pairs.jsonl"), pairs.map((p) => JSON.stringify(p)).join("\n") + "\n");
    from = " built from the library";
  }
  console.log(`${pairs.length} pairs${from}.`);

  const reads = await readPairs({ judge: (state, questions, opts) => judge(state, questions, opts, db) }, pairs, {
    correlation_id: `eval-judge-${randomUUID()}`,
    accept: policy.drafting.citation_check_accept.value,
  });
  const score = scoreReads(reads);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(out, `judge-eval-${stamp}.json`), JSON.stringify({ score, reads }, null, 2));

  console.log(`Agreement ${pct(score.agreement)} · red on contradictions ${pct(score.red_recall)} · wrong reds ${pct(score.false_red)} · green on supported ${pct(score.green_recall)} · wrong greens ${pct(score.false_green)}`);
  console.log(`Failed ${score.failed}, read without Jev ${score.stand_in}.`);
  for (const [expected, row] of Object.entries(score.confusion)) console.log(`  ${expected.padEnd(13)} ${JSON.stringify(row)}`);
  for (const r of reads.filter((r) => r.choice && r.choice !== r.expected).slice(0, 8)) {
    console.log(`  MISS ${r.expected} read as ${r.choice} (${r.probability?.toFixed(2)}): ${r.claim.slice(0, 120)}`);
  }
}

main();
