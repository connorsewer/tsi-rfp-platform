#!/usr/bin/env node
/**
 * G-30. The load run: 50 connections, 30 seconds each, over the pages people sit on most (Today, an
 * RFP's Draft, the Library list with a search, Library search and Ask's read), against a running
 * copy of the app on the UI fixture. Prints p50, p95 and p99 per target with errors, and exits 1
 * when a p95 is over its budget in `budgets.json` or any request failed.
 *
 *   node scripts/load/run.mjs                 # against LOAD_URL (default http://127.0.0.1:3100)
 *   scripts/load/fixture.sh                   # after `npm run build`: a temp copy of the fixture, `next start` on it, then this
 *
 * Reads only: every target is a GET that writes nothing and calls no model. The site password,
 * when the server has one, comes from SITE_PASSWORD in the environment and goes out as Basic auth.
 *
 * Environment:
 *   LOAD_URL          base URL (default http://127.0.0.1:3100)
 *   LOAD_CONNECTIONS  concurrent connections (virtual users), default 50
 *   LOAD_DURATION     seconds per target, default 30
 *   LOAD_WARMUP       seconds of unmeasured load per target first (10 connections), default 5
 *   LOAD_RFP_ID       the RFP whose Draft is loaded (default: Saskatchewan in the UI fixture)
 *   LOAD_ONLY         comma-separated target names to run (default: all)
 *   LOAD_JSON         a path to write the results to as JSON
 *   LOAD_BUDGETS      a budgets file other than scripts/load/budgets.json
 *   LOAD_NO_BUDGET=1  print the numbers, never fail on them (for measuring before setting budgets)
 */
import autocannon from "autocannon";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = (process.env.LOAD_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const connections = Number(process.env.LOAD_CONNECTIONS ?? 50);
const duration = Number(process.env.LOAD_DURATION ?? 30);
const warmup = Number(process.env.LOAD_WARMUP ?? 5);
// The UI fixture's Saskatchewan RFP, at drafting (src/lib/evals/ui-fixture.ts).
const rfpId = process.env.LOAD_RFP_ID ?? "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const only = process.env.LOAD_ONLY ? new Set(process.env.LOAD_ONLY.split(",").map((s) => s.trim())) : null;

/** Every target is a read. Ask's POST (a turn), DELETE (stop) and the press, retry and undo routes are left out: they write or call a model. */
export const TARGETS = [
  { name: "today", path: "/today", html: true },
  { name: "draft", path: `/rfps/${rfpId}/drafting`, html: true },
  { name: "library", path: "/content?q=collections", html: true },
  { name: "library_search", path: "/content/hits?q=collections" },
  { name: "ask_read", path: "/api/ask" },
];

function headersFor(target) {
  const h = { accept: target.html ? "text/html,application/xhtml+xml" : "application/json" };
  const password = process.env.SITE_PASSWORD;
  if (password) h.authorization = `Basic ${Buffer.from(`load:${password}`).toString("base64")}`;
  return h;
}

/** Nearest-rank percentile over sorted latencies, in ms. */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

async function preflight(target) {
  const res = await fetch(base + target.path, { headers: headersFor(target), redirect: "manual" });
  await res.arrayBuffer();
  if (res.status !== 200) throw new Error(`${target.name}: GET ${target.path} answered ${res.status}, not 200. Is the server up on the fixture, with ASK=on and CSP=enforce for Ask?`);
}

function runOne(target, { connections, duration }) {
  return new Promise((resolve, reject) => {
    const latencies = [];
    let non2xx = 0;
    const instance = autocannon(
      { url: base + target.path, connections, duration, headers: headersFor(target), timeout: 60 },
      (err, result) => {
        if (err) return reject(err);
        latencies.sort((a, b) => a - b);
        resolve({
          name: target.name,
          path: target.path,
          requests: result.requests.total,
          rps: Math.round(result.requests.average),
          p50: round(percentile(latencies, 50)),
          p95: round(percentile(latencies, 95)),
          p99: round(percentile(latencies, 99)),
          max: round(latencies.at(-1) ?? null),
          // autocannon counts a timeout among its errors too.
          errors: result.errors + non2xx,
          non2xx,
          timeouts: result.timeouts,
        });
      },
    );
    instance.on("response", (_client, status, _bytes, ms) => {
      latencies.push(ms);
      if (status < 200 || status >= 300) non2xx++;
    });
  });
}

const round = (n) => (n == null ? null : Math.round(n));

function readBudgets() {
  const file = process.env.LOAD_BUDGETS ?? path.join(here, "budgets.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function main() {
  const targets = TARGETS.filter((t) => !only || only.has(t.name));
  console.log(`Load: ${connections} connections, ${duration}s per target after ${warmup}s of warm-up, against ${base}${process.env.SITE_PASSWORD ? " (site password)" : ""}.`);
  // One request each first: a target that isn't answering 200 stops the run before it measures anything.
  for (const t of targets) await preflight(t);
  const results = [];
  for (const t of targets) {
    // Unmeasured: the route's code warms and the startup timers settle before the numbers start.
    if (warmup > 0) await runOne(t, { connections: Math.min(10, connections), duration: warmup });
    const r = await runOne(t, { connections, duration });
    results.push(r);
    console.log(`  ${t.name.padEnd(15)} ${String(r.requests).padStart(6)} req  ${String(r.rps).padStart(4)} rps  p50 ${ms(r.p50)}  p95 ${ms(r.p95)}  p99 ${ms(r.p99)}  errors ${r.errors}`);
  }

  const budgets = process.env.LOAD_NO_BUDGET === "1" ? null : readBudgets();
  const breaches = [];
  if (budgets) {
    for (const r of results) {
      const b = budgets.targets?.[r.name];
      if (b?.p95_ms != null && r.p95 > b.p95_ms) breaches.push(`${r.name}: p95 ${r.p95} ms is over its ${b.p95_ms} ms budget`);
      if (r.errors > (budgets.max_errors ?? 0)) breaches.push(`${r.name}: ${r.errors} failed requests (${r.non2xx} not 2xx, ${r.timeouts} timed out)`);
    }
  }
  if (process.env.LOAD_JSON) fs.writeFileSync(process.env.LOAD_JSON, JSON.stringify({ at: new Date().toISOString(), base, connections, duration, results, breaches }, null, 2));

  console.log("");
  console.log("| Target | Requests | p50 ms | p95 ms | p99 ms | Errors | p95 budget |");
  console.log("|---|---|---|---|---|---|---|");
  for (const r of results) console.log(`| ${r.name} | ${r.requests} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.errors} | ${budgets?.targets?.[r.name]?.p95_ms ?? "-"} |`);
  if (breaches.length) {
    console.error(`\nOver budget:\n  ${breaches.join("\n  ")}`);
    process.exit(1);
  }
  console.log(budgets ? "\nEvery target is within its budget." : "\nBudgets not checked (LOAD_NO_BUDGET=1).");
}

const ms = (n) => `${String(n).padStart(5)} ms`;

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
