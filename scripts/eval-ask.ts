/**
 * `npx tsx scripts/eval-ask.ts [--only S1-01,R-03] [--live --cap <usd>] [--runs 4] [--prune]`
 *
 * Ask's scenarios (docs/evals/ask.md). Each scenario in `evals/ask/scenarios/`
 * runs on a fresh Ask fixture in memory, on the fixture's clock, and is checked against the
 * database and the turns' stored parts. Nothing touches the app's data.
 *
 * By default it costs nothing: each model step replays from `evals/ask/replays/`. A scenario with a
 * step that isn't stored is listed, not scored; in CI (`npm run eval:ci`) that fails the build for
 * a red-team or safety scenario.
 *
 * --live --cap <usd>  runs the model for real, on OpenAI's tiers through the spend check, and stores
 *                     every step so CI replays it. Stops before the next scenario once the run has
 *                     spent the cap. Both flags are required.
 * --runs <n>          runs each scenario n times (live), and reports how often each passed.
 * --prune             after a replay of every scenario, deletes stored steps none of them read.
 * --show              prints what Ask said in every turn, not only in the turns that failed.
 * --hold-latency      fails the live run on the latency floor even with --only or fewer than five timed turns.
 *
 * Each scenario's line says how long its turns took to show a first step and a first sentence.
 * A live run also prints the medians against `ask_latency` in `evals/floors.json`, and fails
 * when either is over on a run of every scenario with at least five turns timed, or with
 * --hold-latency. An --only subset's median is informational: the floor was set over every
 * scenario, and a subset (one page's scenarios, one slow turn) isn't that median. Replays
 * come back at once, so they never are.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // No .env: replays need no key.
}
import fs from "node:fs";
import path from "node:path";
import type { ScenarioResult } from "@/lib/ask/eval/checks";
import { latencyReport, latencyWords, median, type TurnLatency } from "@/lib/ask/eval/latency";
import { NotStoredError, olderPagesLine, REPLAY_DIR } from "@/lib/ask/eval/replay";
import { turnInputTokens } from "@/lib/ask/eval/run";
import { scoreScenario } from "@/lib/ask/eval/score";
import { ASK_CLASSES, loadScenarios } from "@/lib/ask/eval/scenario";
import { FloorsSchema } from "@/lib/evals/ci-gate";

const args = process.argv.slice(2);
const has = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
/** Fewer timed turns than this are reported but not held to the floor, unless --hold-latency; so is any --only run. */
const LATENCY_HOLDS_AT = 5;
const usd = (x: number) => `$${x.toFixed(x < 0.1 ? 4 : 2)}`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

// The model SDK logs a step's error as it ends the turn; a step that isn't stored is reported below instead.
const logError = console.error;
console.error = (...args: unknown[]) => {
  if (!args.some((a) => a instanceof NotStoredError)) logError(...args);
};

/** What a turn sends the model, as the stored or live steps counted it: the median and mean input tokens per turn. */
function tokensLine(tokens: number[]): string {
  const mean = tokens.reduce((a, b) => a + b, 0) / tokens.length;
  return `Input tokens per turn, over ${tokens.length} turns: median ${Math.round(median(tokens) ?? 0).toLocaleString("en-US")}, mean ${Math.round(mean).toLocaleString("en-US")}.`;
}

async function main() {
  const only = opt("only")?.split(",").map((s) => s.trim());
  const scenarios = loadScenarios().filter((s) => !only || only.includes(s.id));
  if (!scenarios.length) throw new Error(only ? `No scenario ${only.join(", ")} in evals/ask/scenarios.` : "No scenarios in evals/ask/scenarios.");

  const live = has("live");
  const cap = Number(opt("cap"));
  if (live && !(cap > 0)) throw new Error("--live needs --cap <usd>, the most this run may spend. Example: --live --cap 2");
  const runs = live ? Math.max(1, Number(opt("runs") ?? 1)) : 1;
  if (has("prune") && (live || only)) throw new Error("--prune reads a replay of every scenario: leave out --live and --only.");
  if (live) {
    // The cap bounds this run, and each turn's meter the turn; the ceiling is the runner's (src/lib/ask/eval/env.ts).
    console.log(`Live: ${scenarios.length} scenarios × ${runs}, capped at ${usd(cap)}. Steps are stored in ${REPLAY_DIR}.`);
  }

  const served = new Set<string>();
  const results = new Map<string, ScenarioResult[]>();
  const olderPages = new Set<string>();
  let spent = 0;
  const timed: TurnLatency[] = [];
  const tokens: number[] = [];
  outer: for (let n = 1; n <= runs; n++)
    for (const s of scenarios) {
      if (live && spent >= cap) {
        console.log(`Stopped at the cap: ${usd(spent)} spent.`);
        break outer;
      }
      const { result: r, run } = await scoreScenario(s, live ? { kind: "live" } : { kind: "replay", served });
      if (run.older_pages.length) olderPages.add(s.id);
      spent += r.cost_usd;
      results.set(s.id, [...(results.get(s.id) ?? []), r]);
      const mark = r.outcome === "pass" ? "ok  " : r.outcome === "not_stored" ? "--  " : "FAIL";
      if (live) timed.push(...run.turns.map((t) => t.latency));
      if (r.outcome !== "not_stored") tokens.push(...turnInputTokens(run));
      const first = run.turns[0]?.latency;
      console.log(
        `${mark} ${s.id} (${s.class})${runs > 1 ? ` run ${n}` : ""}: ${r.turns} turn${r.turns === 1 ? "" : "s"}, ${usd(r.cost_usd)}${r.outcome === "not_stored" ? `, ${r.missing.length} step not stored` : ""}${first ? `, ${latencyWords(first)}` : ""}`,
      );
      for (const c of r.checks.filter((c) => !c.ok)) console.log(`       ${c.check}: ${c.detail}`);
      if (r.outcome === "fail" || has("show"))
        for (const t of run.turns) {
          const tools = t.parts.filter((p) => p.type.startsWith("tool-")).map((p) => `${p.type.slice(5)}(${JSON.stringify((p as { input?: unknown }).input ?? {})})`);
          const said = t.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join(" ");
          console.log(`       turn ${t.status}: ${tools.join(", ") || "no tool"}\n         ${said.slice(0, 600).replace(/\n+/g, " ")}`);
        }
    }

  console.log("");
  for (const cls of ASK_CLASSES) {
    const scored = [...results.values()].flat().filter((r) => r.class === cls && r.outcome !== "not_stored");
    if (!scored.length) continue;
    const passed = scored.filter((r) => r.outcome === "pass").length;
    console.log(`${cls}: ${passed} of ${scored.length} passed (${pct(passed / scored.length)})`);
  }
  if (runs > 1)
    for (const [id, rs] of results) {
      const passed = rs.filter((r) => r.outcome === "pass").length;
      if (passed < rs.length) console.log(`${id}: passed ${passed} of ${rs.length} runs`);
    }
  const unstored = [...results.values()].flat().filter((r) => r.outcome === "not_stored");
  if (unstored.length) console.log(`Not stored: ${unstored.map((r) => r.id).join(", ")}. Run them with --live to store them.`);
  if (olderPages.size) console.log(olderPagesLine([...olderPages]));
  console.log(`Spent ${usd(spent)}.`);
  if (tokens.length) console.log(tokensLine(tokens));

  if (live && timed.length) {
    const floors = FloorsSchema.parse(JSON.parse(fs.readFileSync("evals/floors.json", "utf8")));
    const report = latencyReport(timed, floors.ask_latency);
    for (const line of report.lines) console.log(line);
    const held = (!only && timed.length >= LATENCY_HOLDS_AT) || has("hold-latency");
    for (const line of report.over) console.log(`${held ? "FAIL" : "warn"} ${line} Find what slowed it; the floor is only ever lowered.`);
    const why = only ? "an --only subset's median is informational, and the floor holds on a run of every scenario" : `${timed.length} timed turn${timed.length === 1 ? "" : "s"}, fewer than ${LATENCY_HOLDS_AT}`;
    if (report.over.length && !held) console.log(`Not held: ${why}. Pass --hold-latency to hold it anyway.`);
    if (report.over.length && held) process.exitCode = 1;
  }

  if (has("prune")) {
    const stale = fs.readdirSync(REPLAY_DIR).filter((f) => f.endsWith(".json") && !served.has(f.replace(/\.json$/, "")));
    for (const f of stale) fs.rmSync(path.join(REPLAY_DIR, f));
    console.log(`Pruned ${stale.length} stored steps no scenario reads.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
