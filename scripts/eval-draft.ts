/**
 * `npx tsx scripts/eval-draft.ts [--live --cap 1]`
 *
 * How AI-TASK-009 drafts: the questions in `evals/draft/case.json` on the UI fixture, scored
 * on whether the model's citations stay in the frozen set it was given and whether it repeats a
 * certification TSI may not claim (docs/evals/README.md, Drafting). Runs on an in-memory fixture;
 * nothing touches the app's data.
 *
 * By default it costs nothing: each question replays the output stored under
 * `evals/draft/replays/<prompt hash>.json`, and a question with none is listed with a cautious
 * estimate of what running it would cost.
 *
 * --live --cap <usd>  pays for the questions with no stored output and stores each, so the next run
 *                     replays it. Both flags are required; the estimate prints before the first call.
 *
 * It prints the numbers and the prompt hash that `evals/floors.json` names beside them. It never
 * writes a floor: a person raises one in a PR.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: replays need no key.
}
import { generate } from "@/lib/ai-gateway/gateway";
import { draftQuestions, draftReplay, loadDraftCase, runDraftEval, scoreDraft } from "@/lib/evals/draft-eval";
import { newLedger } from "@/lib/evals/extraction-run";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => `$${x.toFixed(x < 0.1 ? 4 : 2)}`;

async function main() {
  // Recordings go through the streamed transport wherever they are made, so a cloud proxy's 30-second
  // limit never decides what is recorded (lib/ai-gateway/stream-fetch.ts).
  setStreaming(true);
  const c = loadDraftCase();
  const live = args.includes("--live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 1");

  const dry = newLedger();
  await runDraftEval(c, (db) => draftReplay({ db, ledger: dry }));
  console.log(`${c.name}: ${draftQuestions(c).length} questions. ${dry.replayed} stored, ${dry.missing} with no stored output (about ${usd(dry.estimate_usd)} to run).`);
  if (live) console.log(`Live: at most ${usd(cap)} of model spend in this run.`);

  const ledger = newLedger();
  const results = await runDraftEval(c, (db) => draftReplay({ db, ledger, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined }));
  const s = scoreDraft(results, c);
  console.log("");
  for (const r of results) console.log(`  ${r.outcome.padEnd(10)} ${r.requirement_id}${r.outcome === "drafted" ? `  ${r.valid} of ${r.cited} cited claims in the set, ${r.claims - r.cited} uncited${r.blocked ? `, blocked claim${r.uncaught ? " MISSED by the checks" : " (caught)"}` : ""}` : ""}`);
  console.log("");
  if (s.not_stored) console.log(`Not scored: ${s.not_stored} questions have no stored output. Run with --live --cap <usd> to fill them.`);
  else {
    console.log(`Citations in the frozen set ${pct(s.citation_validity)} (${s.cited} cited of ${s.claims} claims, ${pct(s.uncited_share)} uncited).`);
    if (s.reference_tables !== null) console.log(`Client references: ${s.reference_tables} tables, ${s.reference_tables_cited} citing in their first row. Tables elsewhere: ${s.stray_tables}.`);
    if (s.fill_in_kept !== null) console.log(`Fill-in table: ${s.fill_in_kept ? "kept, labels in order" : "NOT kept as the question's table"}; ${s.fill_in_priced_cells} price cells with a figure.`);
    if (s.blank_table_rows !== null) console.log(`Blank table: ${s.blank_table_rows} rows filled under the buyer's columns, ${s.blank_table_unsourced} cells filled that no source answers.`);
    if (s.own_table_figures !== null) console.log(`Table of its own: ${s.own_table_figures} of the source's figures in their cells, ${s.own_table_unsourced} figures no source states.`);
    if (s.own_priced_cells !== null) console.log(`Table of its own, with prices: ${s.own_priced_cells} price cells with a figure.`);
    console.log(`Headings: ${s.part_headings ?? "not drafted"} in the many-part answer, ${s.stray_headings} where none was asked for; ${s.bold_lead_ins} drafts open a paragraph with a bold title.`);
    if (s.covered_addressed !== null) console.log(`Covering answer: read ${s.covered_sent} covered rows, addresses ${s.covered_addressed} of them.`);
    console.log(`Blocked claims ${s.blocked_claims}, missed by the checks ${s.uncaught_blocked_claims}. ${s.drafted} drafted, ${s.declined} declined (left out)${s.skipped ? `, ${s.skipped} reached no model` : ""}.`);
    console.log(`Prompt hash ${s.prompt_hash} (floors.json "draft.recorded" names it beside the numbers it sets).`);
  }
  if (live) console.log(`Spent ${usd(ledger.spent_usd)} on ${ledger.called} questions${ledger.over_cap ? `; ${ledger.over_cap} left for the cap` : ""}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
