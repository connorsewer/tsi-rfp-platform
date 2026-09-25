/**
 * `npx tsx scripts/sample-judge-pairs.ts [--db data/rfp.sqlite] [--n 200] [--out data/evals/judge-labels.csv]`
 *
 * AI plan phase 2.3. Samples real (sentence, passage) pairs for Connor to label once, so the
 * sentence check is measured against a person rather than against pairs built by rule. The pairs
 * are the ones the check itself reads: each drafted answer's sentences against the best-matching
 * passage of the sources frozen for it (draft/citation-check.ts `citationPairs`). The sample is
 * spread over what the check showed, at least a third not green where there are enough, but the
 * sheet never says what the check showed, so the label is the labeler's own.
 *
 * Output, one row per pair (open it in a spreadsheet and fill `supported`):
 *
 *   id,claim,passage,supported,note,source
 *   p-3f9a1c0e,TSI has 14 offices in the US.,"TSI operates 14 offices across the United States, ...",,,Company overview
 *
 * `supported` is yes (the passage says it), no (it doesn't say it) or contradicts (it says the
 * opposite); `note` is free text. Then `npx tsx scripts/eval-judge.ts` reads the labeled rows.
 *
 * It works on a copy of the database and writes nothing to it. No model or judge calls. It
 * refuses to overwrite a sheet that already has labels in it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { openDb } from "@/lib/domain/db";
import { judgeCandidates } from "@/lib/evals/judge-candidates";
import { readLabeledPairs, samplePairs, toLabelCsv, type CandidatePair } from "@/lib/evals/judge-labels";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const source = opt("db") ?? process.env.DATABASE_PATH ?? "./data/rfp.sqlite";
  const n = Number(opt("n") ?? 200);
  const out = opt("out") ?? "data/evals/judge-labels.csv";

  if (fs.existsSync(out)) {
    const existing = readLabeledPairs(fs.readFileSync(out, "utf8"), out);
    if (existing.pairs.length) throw new Error(`${out} already has ${existing.pairs.length} labeled rows. Pass --out to write a new sheet elsewhere.`);
  }

  const copy = path.join(os.tmpdir(), `sample-judge-pairs-${randomUUID()}.sqlite`);
  const src = new Database(source, { readonly: true, fileMustExist: true });
  await src.backup(copy);
  src.close();
  const db = openDb(copy);

  const { answers, candidates } = judgeCandidates(db);
  fs.rmSync(copy, { force: true });
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(copy + suffix, { force: true });

  const sample = samplePairs(candidates, n);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, toLabelCsv(sample.map((s) => ({ id: s.id, claim: s.claim, passage: s.passage, source: s.source }))));
  const shownAs = (v: CandidatePair["verdict"]) => sample.filter((s) => s.verdict === v).length;
  console.log(`${answers} drafted answers, ${candidates.length} pairs the check reads. Sampled ${sample.length} into ${out}: the check showed ${shownAs("green")} green, ${shownAs("amber")} amber, ${shownAs("red")} red, and ${shownAs(null)} with no stored read.`);
  if (sample.length < n) console.log(`Fewer than ${n}: the database has only ${sample.length} distinct pairs. Draft more answers, then sample again with --out.`);
  console.log(`Fill "supported" with yes, no or contradicts, then run: npx tsx scripts/eval-judge.ts --pairs ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
