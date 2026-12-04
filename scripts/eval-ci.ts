/**
 * `npx tsx scripts/eval-ci.ts`
 *
 * D-116. The evals as a CI step (see src/lib/evals/ci-gate.ts). Spends nothing and needs no key:
 * - extraction: every case under `evals/extraction/` replayed from its stored outputs;
 * - the sentence check: the stored reads in `evals/judge/reads.json` (the file
 *   scripts/eval-judge.ts writes), re-coloured at today's citation line, so moving the line in
 *   config/policy.ts is measured against the labels;
 * - Ask: every scenario under `evals/ask/scenarios/` on a fresh fixture, each model step replayed
 *   from `evals/ask/replays/` while the tools run for real (docs/evals/ask.md);
 * - drafting: AI-TASK-009 over the UI fixture's SGI questions, replayed from `evals/draft/replays/`;
 * - scanned pages (parsing step 4): pages of the FAU ITN made into a scan and read back, offline, about 35 seconds;
 * - places (D-248): AI-TASK-039 over the outlines in `evals/places/cases.json`, replayed from `evals/places/replays/`;
 * - the AI reader of proposals TSI sent (D-552): AI-TASK-053 over the made-up files in `evals/proposal-reader/cases.json`,
 *   replayed from `evals/proposal-reader/replays/`;
 * - suggested sheet marks (D-593): AI-TASK-055 over the invented rows in `evals/sheet-marks/cases.json`, replayed from
 *   `evals/sheet-marks/replays/`.
 * Fails when a scored number is under its floor in `evals/floors.json`. In CI, anything not scored fails too, with
 * the command that records it (`requireScored`); a run on a laptop lists it as a warning.
 */
import fs from "node:fs";
import { policy } from "@/config/policy";
import { verdictFor } from "@/lib/draft/citation-check";
import { NotStoredError, olderPagesLine } from "@/lib/ask/eval/replay";
import { loadScenarios, MUST_STORE } from "@/lib/ask/eval/scenario";
import { scoreScenario } from "@/lib/ask/eval/score";
import { gate, FloorsSchema, NOT_SCORED, requireScored, type AskResult, type ExtractionResult } from "@/lib/evals/ci-gate";
import { draftReplay, loadDraftCase, runDraftEval, scoreDraft } from "@/lib/evals/draft-eval";
import { scoreExtraction } from "@/lib/evals/extraction-eval";
import { findCases, loadCase, newLedger, replayGateway, runCase } from "@/lib/evals/extraction-run";
import { loadPlaceCases, PLACES_DIR, runPlacesEval } from "@/lib/evals/places-eval";
import { scoreReads, type EvalRead } from "@/lib/evals/judge-eval";
import { runScanEval } from "@/lib/evals/scan-eval";
import { loadProposalReaderCases, PROPOSAL_READER_DIR, runProposalReaderEval } from "@/lib/evals/proposal-reader-eval";
import { loadSheetMarkCases, runSheetMarkEval, SHEET_MARKS_DIR } from "@/lib/evals/sheet-marks-eval";
import { openDb } from "@/lib/domain/db";

const READS = "evals/judge/reads.json";
const FLOORS = "evals/floors.json";
const ci = !!process.env.GITHUB_ACTIONS;

// The model SDK logs a step's error as it ends an Ask turn; a step that isn't stored is reported by the gate instead.
const logError = console.error;
console.error = (...args: unknown[]) => {
  if (!args.some((a) => a instanceof NotStoredError)) logError(...args);
};

async function main() {
  const floors = FloorsSchema.parse(JSON.parse(fs.readFileSync(FLOORS, "utf8")));

  const extraction: ExtractionResult[] = [];
  for (const dir of findCases("evals/extraction")) {
    const c = loadCase(dir);
    const ledger = newLedger();
    const run = await runCase(c, (db) => replayGateway({ dir: c.dir, ledger, db }), ledger);
    extraction.push({ slug: c.slug, pdf: c.files.some((f) => /\.pdf$/i.test(f)), windows: run.result.windows, windows_not_run: run.windows_not_run, score: run.windows_not_run ? null : scoreExtraction(c.labels.requirements, run.items) });
  }

  let judge = null;
  if (fs.existsSync(READS)) {
    const accept = policy.drafting.citation_check_accept.value;
    const stored = (JSON.parse(fs.readFileSync(READS, "utf8")) as { reads: EvalRead[] }).reads;
    judge = scoreReads(stored.map((r) => ({ ...r, verdict: r.choice && r.probability !== null ? verdictFor(r.choice, r.probability, accept) : null })));
  }

  const ask: AskResult[] = [];
  const olderPages: string[] = [];
  for (const s of loadScenarios()) {
    // Scored one at a time, each scenario's database closed before the next opens.
    const { result: r, run } = await scoreScenario(s, { kind: "replay" });
    if (run.older_pages.length) olderPages.push(s.id);
    ask.push({ id: r.id, class: r.class, outcome: r.outcome, must_store: MUST_STORE.has(r.class) });
    for (const c of r.checks.filter((c) => !c.ok)) console.log(`      Ask ${r.id} ${c.check}: ${c.detail}`);
  }

  const draftLedger = newLedger();
  const draftCase = loadDraftCase();
  const draft = scoreDraft(await runDraftEval(draftCase, (db) => draftReplay({ db, ledger: draftLedger })), draftCase.references?.requirement_id, draftCase.fill_in, draftCase.parts?.requirement_id, draftCase.covers?.requirement_id);

  const placesLedger = newLedger();
  const places = await runPlacesEval(loadPlaceCases(), (db) => replayGateway({ dir: PLACES_DIR, ledger: placesLedger, db }));

  const readerLedger = newLedger();
  const proposalReader = await runProposalReaderEval(loadProposalReaderCases(), replayGateway({ dir: PROPOSAL_READER_DIR, ledger: readerLedger, db: openDb(":memory:") }), () => readerLedger.missing);

  const marksLedger = newLedger();
  const marksDb = openDb(":memory:");
  const sheetMarks = await runSheetMarkEval(loadSheetMarkCases(), () => replayGateway({ dir: SHEET_MARKS_DIR, ledger: marksLedger, db: marksDb }));

  const scored = gate(floors, extraction, judge, ask, draft, await runScanEval(), places, proposalReader, sheetMarks);
  const report = ci ? requireScored(scored) : scored;
  for (const p of report.passes) console.log(`ok    ${p}`);
  for (const n of report.notes) console.log(`note  ${n}`);
  for (const w of report.warnings) console.log(ci ? `::warning title=Eval not scored::${w}` : `warn  ${w}`);
  // D-184: a step recorded under another page list still replays and is scored; the run names it, and nothing fails for it.
  if (olderPages.length) console.log(ci ? `::warning title=Ask replays under an older page list::${olderPagesLine(olderPages)}` : `warn  ${olderPagesLine(olderPages)}`);
  for (const f of report.failures) console.log(ci ? `::error title=${f.startsWith(NOT_SCORED) ? "Eval not scored" : "Eval under its floor"}::${f}` : `FAIL  ${f}`);
  console.log(`${report.passes.length} at or above the floor, ${scored.failures.length} under, ${scored.warnings.length} not scored.`);
  if (report.failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
