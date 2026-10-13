/**
 * `npx tsx scripts/eval-extraction.ts [--case regina-41] [--live --cap 0.50] [--stub] [--out data/evals]`
 *
 * AI plan phase 2.1. How much of each labeled RFP requirement extraction (the passages read, AI-TASK-036 and 037) finds:
 * recall (and recall of the mandatory requirements and the forms to submit), precision, and what
 * each RFP missed. Cases are the folders under `evals/extraction/` (see docs/evals/README.md for
 * adding one). Every case runs in its own in-memory database; nothing touches the app's data.
 *
 * By default it costs nothing: each extraction window replays the output stored under the case's
 * `replays/<prompt hash>.json`. A window with no stored output (never run, or the prompt or the
 * files changed) is reported, with a cautious estimate of what running it would cost, and that
 * case is not scored.
 *
 * --live --cap <usd>  pays for the windows with no stored output, on the tiers the tasks name and the provider the environment
 *                     picks (AI_DEFAULT_PROVIDER), and stores each output so the next run replays it.
 *                     Stops before any window that would take the run past the cap. Both flags are
 *                     required; the cap and the estimate print before the first call. These calls
 *                     run on a scratch database, so they don't show in the app's spend.
 * --stub              the rule-based stand-in instead of a model: checks the harness, says nothing
 *                     about extraction quality.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: replays and the stub need no key.
}
import fs from "node:fs";
import path from "node:path";
import { generate } from "@/lib/ai-gateway/gateway";
import { createExtractStubGateway } from "@/lib/extract/stub-gateway";
import { coverage, scoreExtraction, totalScore, type CaseScore } from "@/lib/evals/extraction-eval";
import { findCases, loadCase, newLedger, replayGateway, runCase, type CaseRun } from "@/lib/evals/extraction-run";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";

const args = process.argv.slice(2);
const has = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => `$${x.toFixed(x < 0.1 ? 4 : 2)}`;
const clip = (s: string, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function main() {
  // Recordings go through the streamed transport wherever they are made, so a cloud proxy's 30-second
  // limit never decides what is recorded (lib/ai-gateway/stream-fetch.ts).
  setStreaming(true);
  const root = "evals/extraction";
  const only = opt("case");
  const dirs = findCases(root).filter((d) => !only || path.basename(d) === only);
  if (!dirs.length) throw new Error(only ? `No case "${only}" under ${root}.` : `No cases under ${root}.`);
  const cases = dirs.map(loadCase);

  const live = has("live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 0.50");
  if (live && has("stub")) throw new Error("Pick --live or --stub, not both.");

  // A dry pass first, so the estimate prints before anything is paid for.
  const ledger = newLedger();
  if (!has("stub")) {
    const dry = newLedger();
    for (const c of cases) await runCase(c, (db) => replayGateway({ dir: c.dir, ledger: dry, db }), dry);
    console.log(`${cases.length} cases. ${dry.replayed} windows stored, ${dry.missing} with no stored output (about ${usd(dry.estimate_usd)} to run).`);
    if (live) console.log(`Live: at most ${usd(cap)} of model spend in this run. Windows that would pass it are left for another run.`);
    else if (dry.missing) console.log(`Cases with a window missing are listed but not scored. Run with --live --cap <usd> to fill them.`);
  } else {
    console.log(`${cases.length} cases, read by the rule-based stand-in. This checks the harness, not extraction.`);
  }

  const runs: Array<CaseRun & { score: CaseScore | null }> = [];
  for (const c of cases) {
    const run = has("stub")
      ? await runCase(c, () => createExtractStubGateway())
      : await runCase(c, (db) => replayGateway({ dir: c.dir, ledger, db, live: live ? { generate: (t, i, o) => generate(t, i, o, db), cap_usd: cap } : undefined }), ledger);
    runs.push({ ...run, score: run.windows_not_run ? null : scoreExtraction(c.labels.requirements, run.items) });
  }

  console.log("");
  for (const r of runs) {
    const s = r.score;
    const head = `${r.loaded.labels.name} (${r.loaded.slug})`;
    if (!s) {
      console.log(`${head}\n  not scored: ${r.windows_not_run} of ${r.result.windows} windows have no stored output.\n`);
      continue;
    }
    console.log(head);
    const confirm = r.items.filter((i) => i.to_confirm).length;
    console.log(`  exact ${s.exact.found} of ${s.exact.labeled} (${pct(s.exact_match)}): the RFP's words, number and kind${confirm ? ` · ${confirm} rows the two reads differ on, to confirm` : ""}`);
    for (const m of s.exact.missed) {
      // What the list made of it, by the buyer's number: the kind it got, and whether it waits for a person to confirm.
      const got = m.label ? r.items.find((i) => !i.artifact && i.source_label?.replace(/[.):]+$/, "") === m.label && coverage(m.text, i.text) >= 0.6) : undefined;
      const seen = got ? ` · listed as ${got.kind}${got.to_confirm ? ", to confirm" : ""}` : "";
      console.log(`  not exact  ${m.id}${m.kind ? ` (${m.kind}${seen})` : ""}: ${clip(m.text)}`);
    }
    console.log(`  found ${s.found} of ${s.labeled} (${pct(s.recall)}) · mandatory ${s.mandatory.found} of ${s.mandatory.labeled} · forms ${s.forms.found} of ${s.forms.labeled} · precision ${pct(s.precision)} of ${s.rows} rows${s.repeats ? ` · ${s.repeats} repeated` : ""}${s.parts ? ` · ${s.parts} parts of split questions` : ""}`);
    for (const m of s.missed) console.log(`  missed  ${m.id}${m.mandatory ? " (mandatory)" : ""}${m.form ? " (form)" : ""}: ${clip(m.text)}`);
    for (const e of s.extra) console.log(`  extra   ${e.source_label ? `${e.source_label}: ` : ""}${clip(e.text)}`);
    console.log("");
  }

  const scored = runs.flatMap((r) => (r.score ? [r.score] : []));
  if (scored.length) {
    const t = totalScore(scored);
    console.log(`All scored cases (${scored.length}): recall ${pct(t.recall)} (${t.found} of ${t.labeled}) · mandatory ${pct(t.mandatory_recall)} (${t.mandatory.found} of ${t.mandatory.labeled}) · forms ${pct(t.form_recall)} (${t.forms.found} of ${t.forms.labeled}) · precision ${pct(t.precision)} (${t.rows_matched} of ${t.rows} rows)`);
  }
  if (live) console.log(`Spent ${usd(ledger.spent_usd)} on ${ledger.called} windows${ledger.over_cap ? `; ${ledger.over_cap} left for the cap` : ""}.`);

  const out = opt("out") ?? "data/evals";
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `extraction-eval-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify(
      { mode: has("stub") ? "stub" : live ? "live" : "replay", ledger, cases: runs.map((r) => ({ slug: r.loaded.slug, name: r.loaded.labels.name, windows: r.result.windows, windows_not_run: r.windows_not_run, score: r.score })) },
      null,
      2,
    ),
  );
  console.log(`Written to ${file}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
