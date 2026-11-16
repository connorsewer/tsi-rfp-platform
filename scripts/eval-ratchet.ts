/**
 * `npx tsx scripts/eval-ratchet.ts`
 * `npx tsx scripts/eval-ratchet.ts --measure <case> [--times 3] --cap <usd> [--because "<reason>"] [--from <folder>]`
 *
 * D-526. A real bid's own floors (`extraction_cases` in `evals/floors.json`, src/lib/evals/case-floors.ts).
 *
 * With no flags it costs nothing: each listed case is scored from its stored outputs and its floors are
 * raised where the run beat them by more than their margin. Run it in the re-record step of a PR that
 * changes reading, and commit evals/floors.json with the replays. It never lowers a floor.
 *
 * --measure <case>   records the case live `--times` times (3 by default) at today's prompt, each into its
 *                    own folder, and sets its floors from the lowest score less the margin (one label, or
 *                    the spread across the recordings, whichever is larger). The last recording becomes the
 *                    case's stored replays. A new bid is listed this way; a listed one whose labels changed
 *                    is measured again. Floors that would go down need --because, which is written into the
 *                    history as lowered_because, for the reviewer to accept. The recordings are kept under
 *                    data/evals/ratchet-<case>-<time>/, so a refused run is finished with --from <that
 *                    folder> instead of being paid for again.
 * --cap <usd>        the most the whole --measure run may spend; about $0.15 a recording on a bid of 100 to
 *                    200 labels.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: a ratchet over stored outputs needs no key.
}
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { generate } from "@/lib/ai-gateway/gateway";
import { setStreaming } from "@/lib/ai-gateway/stream-fetch";
import { CASE_METRICS, CaseFloorsSchema, countsDiffer, currentFloors, measuredFloors, ratchet, remeasured, withCaseFloors, type CaseCounts, type CaseFloors, type MetricScores } from "@/lib/evals/case-floors";
import { caseCounts, caseMetrics, scoreExtraction, type CaseScore } from "@/lib/evals/extraction-eval";
import { hasPdf, loadCase, newLedger, replayGateway, runCase, type LoadedCase } from "@/lib/evals/extraction-run";

const FLOORS = "evals/floors.json";
const ROOT = "evals/extraction";
const RECORDINGS = "recordings.json";
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const pct = (x: number | null | undefined) => (x === undefined || x === null ? "–" : `${(x * 100).toFixed(1)}%`);
const today = () => new Date().toISOString().slice(0, 10);

function readCases(raw: string): Record<string, CaseFloors> {
  return z.record(z.string(), CaseFloorsSchema).parse(JSON.parse(raw).extraction_cases ?? {});
}

function describe(slug: string, before: CaseFloors | undefined, after: CaseFloors) {
  const a = currentFloors(after);
  const b = before ? currentFloors(before) : undefined;
  const parts = CASE_METRICS.filter((m) => a[m] !== undefined).map((m) => (b && b[m] !== a[m] ? `${m} ${pct(b[m])} -> ${pct(a[m])}` : `${m} ${pct(a[m])}`));
  console.log(`  ${slug}: ${parts.join(" · ")}`);
}

async function ratchetAll(raw: string) {
  const cases = readCases(raw);
  const slugs = Object.keys(cases);
  if (!slugs.length) return console.log("No case holds its own floors yet. List one with --measure <case>.");
  const next = { ...cases };
  for (const slug of slugs) {
    const c = loadCase(path.join(ROOT, slug));
    const ledger = newLedger();
    const run = await runCase(c, (db) => replayGateway({ dir: c.dir, ledger, db }), ledger);
    if (run.windows_not_run) throw new Error(`${slug}: ${run.windows_not_run} of ${run.result.windows} windows have no stored output. Record them first: npx tsx scripts/eval-extraction.ts --case ${slug} --live --cap 0.50`);
    const score = scoreExtraction(c.labels.requirements, run.items);
    const changed = countsDiffer(cases[slug].counts, caseCounts(score));
    if (changed.length) throw new Error(`${slug}: its labels changed since its floors were set (${changed.join(", ")}). Measure it again with --measure ${slug}.`);
    next[slug] = ratchet(cases[slug], caseMetrics(score, hasPdf(c)), today());
  }
  const moved = slugs.filter((s) => next[s] !== cases[s]);
  if (!moved.length) return console.log(`No floor moved: no run beat its floor by more than its margin (${slugs.join(", ")}).`);
  fs.writeFileSync(FLOORS, withCaseFloors(raw, next));
  console.log(`Raised in ${FLOORS}:`);
  for (const s of moved) describe(s, cases[s], next[s]);
}

interface Recordings {
  slug: string;
  samples: MetricScores[];
  counts: CaseCounts;
  /** The last recording's folder; its replays/ becomes the case's stored replays. */
  last: string;
}

/** Records the case `--times` times live, each into its own folder under `dir`, and keeps what it measured there. */
async function record(c: LoadedCase, dir: string): Promise<Recordings> {
  const given = opt("times") ?? "3";
  const times = Number(given);
  if (!Number.isInteger(times) || times < 1) throw new Error(`--times must be a whole number, 1 or more (got "${given}").`);
  const cap = Number(opt("cap"));
  if (!(cap > 0)) throw new Error("--measure needs --cap <usd>, the most the whole run may spend. Example: --cap 0.60");
  setStreaming(true);
  const ledger = newLedger();
  const samples: MetricScores[] = [];
  const scores: CaseScore[] = [];
  let last = "";
  for (let i = 1; i <= times; i++) {
    // Each recording in its own folder, so none reads another's stored output.
    const folder = path.join(dir, `recording-${i}`);
    const run = await runCase(c, (db) => replayGateway({ dir: folder, ledger, db, live: { generate: (t, input, o) => generate(t, input, o, db), cap_usd: cap } }), ledger);
    if (run.windows_not_run) throw new Error(`${c.slug}: recording ${i} stopped at the cap with ${run.windows_not_run} windows not run. Nothing was written to the case. Spent $${ledger.spent_usd.toFixed(2)}.`);
    const s = scoreExtraction(c.labels.requirements, run.items);
    scores.push(s);
    samples.push(caseMetrics(s, hasPdf(c)));
    last = folder;
    console.log(`  recording ${i}: recall ${pct(s.recall)} · mandatory ${pct(s.mandatory_recall)} · forms ${pct(s.form_recall)} · precision ${pct(s.precision)}${hasPdf(c) ? ` · exact ${pct(s.exact_match)}` : ""}`);
  }
  console.log(`Spent $${ledger.spent_usd.toFixed(2)} on ${ledger.called} windows.`);
  const rec: Recordings = { slug: c.slug, samples, counts: { ...caseCounts(scores[0]), rows: Math.min(...scores.map((s) => s.rows)) }, last };
  // Kept, so a run refused for a missing --because is finished with --from, not paid for again.
  fs.writeFileSync(path.join(dir, RECORDINGS), JSON.stringify(rec, null, 2));
  return rec;
}

/** Puts the last recording's replays in the case, swapping out the old ones only once the new copy is whole. */
function storeReplays(c: LoadedCase, last: string): string {
  const from = path.join(last, "replays");
  if (!fs.existsSync(from) || !fs.readdirSync(from).length) throw new Error(`${from} holds no replays. Nothing was written to the case.`);
  const replays = path.join(c.dir, "replays");
  const fresh = `${replays}.new`;
  const old = `${replays}.old`;
  fs.cpSync(from, fresh, { recursive: true });
  if (fs.existsSync(replays)) fs.renameSync(replays, old);
  fs.renameSync(fresh, replays);
  if (fs.existsSync(old)) fs.rmSync(old, { recursive: true });
  return replays;
}

async function measure(raw: string, slug: string) {
  const c = loadCase(path.join(ROOT, slug));
  const from = opt("from");
  let rec: Recordings;
  let dir: string;
  if (from) {
    dir = from;
    rec = JSON.parse(fs.readFileSync(path.join(from, RECORDINGS), "utf8")) as Recordings;
    if (rec.slug !== slug) throw new Error(`${from} holds recordings of ${rec.slug}, not ${slug}.`);
    const changed = countsDiffer(rec.counts, caseCounts(scoreExtraction(c.labels.requirements, [])));
    if (changed.length) throw new Error(`${slug}: its labels changed since those recordings (${changed.join(", ")}). Record again.`);
  } else {
    dir = path.join("data/evals", `ratchet-${slug}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    fs.mkdirSync(dir, { recursive: true });
    rec = await record(c, dir);
  }
  const fresh = measuredFloors(rec.samples, rec.counts, today());
  const cases = readCases(raw);
  const before = cases[slug];
  let next = fresh;
  if (before) {
    const r = remeasured(before, fresh, opt("because"));
    if (!r.ok) throw new Error(`${slug}: these recordings would lower ${r.lowered.join(", ")}. Nothing was written to the case; the recordings are kept in ${dir}. If that is right, run again with --from ${dir} --because "<reason>"; the reviewer reads it.`);
    next = r.floors;
  }
  const replays = storeReplays(c, rec.last);
  fs.writeFileSync(FLOORS, withCaseFloors(raw, { ...cases, [slug]: next }));
  console.log(`Floors in ${FLOORS}:`);
  describe(slug, before, next);
  console.log(`Commit ${replays} and ${FLOORS}. The recordings stay in ${dir} (git ignores data/).`);
}

async function main() {
  const raw = fs.readFileSync(FLOORS, "utf8");
  const slug = opt("measure");
  if (args.includes("--measure") && (!slug || slug.startsWith("--"))) throw new Error("--measure needs a case folder name. Example: --measure oregon-corvallis --cap 0.60");
  if (slug) await measure(raw, slug);
  else await ratchetAll(raw);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
