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
import { desc, isNotNull } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";
import { citationPairs } from "@/lib/draft/citation-check";
import { answerSentences } from "@/lib/draft/sentences";
import { frozenSourcesFor } from "@/lib/draft/sources";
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

  // Every version of every drafted answer, newest first: an edit is a new set of sentences.
  const items = db.select().from(response_items).where(isNotNull(response_items.retrieval_snapshot_id)).orderBy(desc(response_items.created_at)).all();
  const candidates: CandidatePair[] = [];
  for (const item of items) {
    const frozen = frozenSourcesFor(db, item.retrieval_snapshot_id!);
    const sliceById = new Map(frozen.sources.map((s) => [s.source_object_id, s.text] as const));
    const titleById = new Map(frozen.used.map((s) => [s.content_item_id, s.title] as const));
    // The check's flag for a sentence is the only record of what it showed; it names one source.
    const shown = new Map(item.governance_flags.filter((f) => f.kind === "citation_check" && f.claim_text).map((f) => [`${f.claim_text}\n${f.source_id ?? ""}`, f.verdict] as const));
    for (const p of citationPairs(answerSentences(item.response_text), sliceById)) {
      const verdict = shown.get(`${p.sentence}\n${p.source_id}`) ?? null;
      candidates.push({ claim: p.sentence, passage: p.text.trim(), source: titleById.get(p.source_id) ?? p.source_id, verdict: verdict === "green" || verdict === "amber" || verdict === "red" ? verdict : null });
    }
  }
  fs.rmSync(copy, { force: true });
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(copy + suffix, { force: true });

  const sample = samplePairs(candidates, n);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, toLabelCsv(sample.map((s) => ({ id: s.id, claim: s.claim, passage: s.passage, source: s.source }))));
  const shownAs = (v: CandidatePair["verdict"]) => sample.filter((s) => s.verdict === v).length;
  console.log(`${items.length} drafted answers, ${candidates.length} pairs the check reads. Sampled ${sample.length} into ${out}: the check showed ${shownAs("green")} green, ${shownAs("amber")} amber, ${shownAs("red")} red, and ${shownAs(null)} with no stored read.`);
  if (sample.length < n) console.log(`Fewer than ${n}: the database has only ${sample.length} distinct pairs. Draft more answers, then sample again with --out.`);
  console.log(`Fill "supported" with yes, no or contradicts, then run: npx tsx scripts/eval-judge.ts --pairs ${out}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
