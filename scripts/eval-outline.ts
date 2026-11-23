/**
 * `npx tsx scripts/eval-outline.ts [--reads <file.json>]`
 *
 * src/lib/evals/outline-eval.ts: the outline read's eval over the invented packages in
 * `evals/outline/cases.json`. It scores what the RFP asks TSI to send: the deliverables, and in each the
 * response outline's items, their order, print words and the passages each answer must answer.
 *
 * --reads <file.json>  a JSON object of reads by case slug, in the agreed shape (OutlineReadSchema), to score
 *                      reads made elsewhere. With no reads, every case is listed as not read: the read
 *                      itself (AI-TASK-048) and its stored replays are not in the repo yet.
 */
import fs from "node:fs";
import {
  loadOutlineCases,
  runOutlineEval,
  type OutlineRead,
} from "@/lib/evals/outline-eval";

const args = process.argv.slice(2);
const i = args.indexOf("--reads");
const file = i >= 0 ? args[i + 1] : undefined;
if (i >= 0 && !file)
  throw new Error("--reads needs a file: --reads reads.json");
const reads = (file ? JSON.parse(fs.readFileSync(file, "utf8")) : {}) as Record<
  string,
  OutlineRead
>;
console.log(
  JSON.stringify(
    runOutlineEval(loadOutlineCases(), (c) => reads[c.slug] ?? null),
    null,
    2,
  ),
);
