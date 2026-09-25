/**
 * `npx tsx scripts/eval-policy-lines.ts [--judge data/evals/judge-eval-<time>.json] [--reads data/evals/policy-reads.jsonl] [--target 0.02] [--out docs/evals/policy-lines.md]`
 *
 * AI plan phase 2.4. For each judged line in src/config/policy.ts, how often the app acts wrongly
 * and how often it misses at today's value, and the value that would keep wrong acts at or under
 * the target. Prints the table and writes it as markdown. Changes no policy value: those wait for
 * approval, and this is the evidence to bring to it.
 *
 * Reads, both optional:
 * --judge  the judge eval's output (scripts/eval-judge.ts); the newest in data/evals by default.
 *          Measures the citation line, green and red, against labeled pairs.
 * --reads  labeled reads for any other line, one JSON object per line:
 *            {"line": "decision.gate_judge_accept", "probability": 0.83, "should_act": true}
 *          `line` is the policy path (with " (green)" or " (red)" for the citation line),
 *          `probability` Jev's number the line compares, `should_act` whether a person says the
 *          app should act on this read. data/evals/policy-reads.jsonl by default, when it exists.
 * No model or judge calls.
 */
import fs from "node:fs";
import path from "node:path";
import type { EvalRead } from "@/lib/evals/judge-eval";
import { linesMarkdown, readsFromJudgeEval, reportLines, type LabeledRead } from "@/lib/evals/policy-lines";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const pct = (x: number | null | undefined) => (x === null || x === undefined ? "–" : `${Math.round(x * 100)}%`);

function newestJudgeEval(dir: string): string | undefined {
  if (!fs.existsSync(dir)) return undefined;
  const files = fs.readdirSync(dir).filter((f) => /^judge-eval-.*\.json$/.test(f)).sort();
  return files.length ? path.join(dir, files[files.length - 1]) : undefined;
}

function main() {
  const target = Number(opt("target") ?? 0.02);
  if (!(target >= 0 && target < 1)) throw new Error("--target is a share between 0 and 1, e.g. 0.02 for 2%.");
  const reads: LabeledRead[] = [];
  const sources: string[] = [];

  const judgeFile = opt("judge") ?? newestJudgeEval("data/evals");
  if (judgeFile) {
    const { reads: judged } = JSON.parse(fs.readFileSync(judgeFile, "utf8")) as { reads: EvalRead[] };
    // Pairs built from the library measure the check against rules, not people; say which it was.
    const labeled = judged.filter((r) => !r.origin.startsWith("built:")).length;
    reads.push(...readsFromJudgeEval(judged));
    sources.push(`${judgeFile} (${judged.length} pairs, ${labeled ? `${labeled} labeled by a person` : "built from the library"})`);
  }
  const readsFile = opt("reads") ?? (fs.existsSync("data/evals/policy-reads.jsonl") ? "data/evals/policy-reads.jsonl" : undefined);
  if (readsFile) {
    const lines = fs.readFileSync(readsFile, "utf8").split("\n").filter((l) => l.trim());
    for (const [i, l] of lines.entries()) {
      const r = JSON.parse(l) as Partial<LabeledRead>;
      if (typeof r.line !== "string" || typeof r.probability !== "number" || typeof r.should_act !== "boolean") throw new Error(`${readsFile} line ${i + 1}: needs line, probability and should_act.`);
      reads.push({ line: r.line, probability: r.probability, should_act: r.should_act });
    }
    sources.push(`${readsFile} (${lines.length} reads)`);
  }

  const reports = reportLines(reads, target);
  for (const r of reports) {
    if (!r.reads) continue;
    const t = r.at_target;
    console.log(`${r.key} at ${r.current}: ${r.reads} reads · wrong acts ${pct(r.at_current?.wrong_act)} · missed ${pct(r.at_current?.missed_act)} · for ≤${pct(target)} wrong: ${t ? `${t.line.toFixed(2)} (missed ${pct(t.missed_act)})` : "no line reaches it"}`);
  }
  const waiting = reports.filter((r) => !r.reads).length;
  if (waiting) console.log(`${waiting} of ${reports.length} lines have no labeled reads yet.`);

  const out = opt("out") ?? "docs/evals/policy-lines.md";
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, linesMarkdown(reports, { target, sources, generated_at: new Date().toISOString() }));
  console.log(`Written to ${out}.`);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
