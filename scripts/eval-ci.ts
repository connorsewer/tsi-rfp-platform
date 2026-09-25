/**
 * `npx tsx scripts/eval-ci.ts`
 *
 * D-116. The evals as a CI step (see src/lib/evals/ci-gate.ts). Spends nothing and needs no key:
 * - extraction: every case under `evals/extraction/` replayed from its stored outputs;
 * - the sentence check: the stored reads in `evals/judge/reads.json` (the file
 *   scripts/eval-judge.ts writes), re-coloured at today's citation line, so moving the line in
 *   config/policy.ts is measured against the labels.
 * Fails when a scored number is under its floor in `evals/floors.json`. What isn't stored prints
 * as a GitHub warning and passes.
 */
import fs from "node:fs";
import { policy } from "@/config/policy";
import { verdictFor } from "@/lib/draft/citation-check";
import { gate, FloorsSchema, type ExtractionResult } from "@/lib/evals/ci-gate";
import { scoreExtraction } from "@/lib/evals/extraction-eval";
import { findCases, loadCase, newLedger, replayGateway, runCase } from "@/lib/evals/extraction-run";
import { scoreReads, type EvalRead } from "@/lib/evals/judge-eval";

const READS = "evals/judge/reads.json";
const FLOORS = "evals/floors.json";
const ci = !!process.env.GITHUB_ACTIONS;

async function main() {
  const floors = FloorsSchema.parse(JSON.parse(fs.readFileSync(FLOORS, "utf8")));

  const extraction: ExtractionResult[] = [];
  for (const dir of findCases("evals/extraction")) {
    const c = loadCase(dir);
    const ledger = newLedger();
    const run = await runCase(c, (db) => replayGateway({ dir: c.dir, ledger, db }), ledger);
    extraction.push({ slug: c.slug, windows: run.result.windows, windows_not_run: run.windows_not_run, score: run.windows_not_run ? null : scoreExtraction(c.labels.requirements, run.items) });
  }

  let judge = null;
  if (fs.existsSync(READS)) {
    const accept = policy.drafting.citation_check_accept.value;
    const stored = (JSON.parse(fs.readFileSync(READS, "utf8")) as { reads: EvalRead[] }).reads;
    judge = scoreReads(stored.map((r) => ({ ...r, verdict: r.choice && r.probability !== null ? verdictFor(r.choice, r.probability, accept) : null })));
  }

  const report = gate(floors, extraction, judge);
  for (const p of report.passes) console.log(`ok    ${p}`);
  for (const w of report.warnings) console.log(ci ? `::warning title=Eval not scored::${w}` : `warn  ${w}`);
  for (const f of report.failures) console.log(ci ? `::error title=Eval under its floor::${f}` : `FAIL  ${f}`);
  console.log(`${report.passes.length} at or above the floor, ${report.failures.length} under, ${report.warnings.length} not scored.`);
  if (report.failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
