/**
 * `npx tsx scripts/prep-proposals.ts "<unzipped proposals folder>" --out <dir>`
 *
 * The library intake gate, steps 1 and 2 (library-intake/standard.md, D-152), for a download of
 * shipped proposals laid out `<Sector>/<Buyer>/Final/<file>`. Splits every Word response into
 * question and answer pieces and writes, with no database and no model calls:
 *   pieces.jsonl      one line per piece, with its bid, buyer, date and file
 *   eval-pairs.jsonl  question pieces as {bid, buyer, date, lob, entity, question, shipped_answer, file},
 *                     the real-question test set for scripts/eval-retrieval.ts
 *   summary.json      counts
 * `scripts/import-proposals.ts` writes the same pieces into a database.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readProposalFolder } from "@/lib/retrieve/import/proposals";

async function main() {
  const root = process.argv[2];
  const outArg = process.argv.indexOf("--out");
  const out = outArg > 0 ? process.argv[outArg + 1] : "proposals-prep";
  if (!root) {
    console.error('Usage: npx tsx scripts/prep-proposals.ts "<folder>" --out <dir>');
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });
  const { pieces, report } = await readProposalFolder(root);
  writeFileSync(path.join(out, "pieces.jsonl"), pieces.map((p) => JSON.stringify(p)).join("\n") + "\n");
  const pairs = pieces
    .filter((p) => p.kind === "question" && p.answer.length >= 40)
    .map((p) => JSON.stringify({ bid: p.bid_key, buyer: p.buyer, date: p.shipped_on, lob: p.line_of_business, entity: p.entity, question: p.question, shipped_answer: p.answer, file: p.file }));
  writeFileSync(path.join(out, "eval-pairs.jsonl"), pairs.join("\n") + "\n");
  const summary = { ...report, pieces: pieces.length, question_pieces: pieces.filter((p) => p.kind === "question").length, eval_pairs: pairs.length };
  writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main();
