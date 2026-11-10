/**
 * D-428, part 2. The weekly walk of the main flows, by hand or from a routine:
 *
 *   npm run walk                 # builds, walks, prints the report and writes walk-results/report.txt
 *   npm run walk -- --no-build   # uses the build already in .next
 *
 * It spends nothing and touches nothing live: it refuses to start with an AI provider key in the
 * environment, and walks its own server on 127.0.0.1 with a fixture database and uploads in a new temp
 * folder that is deleted after the run (playwright.walk.config.ts, tests/walk/). The report is always
 * written, also when every flow passes. Exit 0 when no flow failed twice, 1 otherwise.
 * WALK_BUG_LIST names the bug list the report points to.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PROVIDER_KEYS } from "@/lib/walk/guard";
import { didNotRun, flowsOf, walkReport } from "@/lib/walk/report";

const OUT = path.resolve("walk-results");
const RESULTS = path.join(OUT, "results.json");
const REPORT = path.join(OUT, "report.txt");
const BUG_LIST = process.env.WALK_BUG_LIST ?? "https://claude.ai/artifact/7Q4jNdieVkNqeUNao2ykyH";
/** Steps that call a model: the walk leaves them out, and the report says so. */
const NOT_WALKED = ["Ask", "Draft all and Redraft", "the AI read of a new RFP", "the checks after a save (they stop at once with no key)"];

function finish(text: string, code: number): never {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(REPORT, `${text}\n`);
  process.stdout.write(`\n${text}\n`);
  process.exit(code);
}

const keys = PROVIDER_KEYS.filter((k) => process.env[k]?.trim());
if (keys.length) finish(didNotRun(`an AI provider key is set (${keys.join(", ")}), and the walk spends nothing`), 1);

try {
  if (!fs.lstatSync("data").isSymbolicLink()) finish(didNotRun("data/ already exists in this folder, and the walk keeps its files apart: run it in a fresh checkout"), 1);
} catch {
  // No data/: the usual case.
}

if (!process.argv.includes("--no-build")) {
  // The type check in next build needs more than Node's default heap; add the flag to whatever NODE_OPTIONS the shell has.
  const opts = process.env.NODE_OPTIONS ?? "";
  const heap = /--max-old-space-size=/.test(opts) ? opts : `${opts} --max-old-space-size=6144`.trim();
  const built = spawnSync("npm", ["run", "build"], { stdio: "inherit", env: { ...process.env, NODE_OPTIONS: heap } });
  if (built.status !== 0) finish(didNotRun("main did not build"), 1);
}

fs.rmSync(RESULTS, { force: true });
const env = { ...process.env, WALK_RESULTS: RESULTS, ...(fs.existsSync("/opt/pw-browsers/chromium") && !process.env.PW_CHROMIUM ? { PW_CHROMIUM: "/opt/pw-browsers/chromium" } : {}) };
const walked = spawnSync("npx", ["playwright", "test", "-c", "playwright.walk.config.ts", "--trace", "off"], { stdio: "inherit", env });
if (!fs.existsSync(RESULTS)) finish(didNotRun("the browser run stopped before the first flow"), 1);

const flows = flowsOf(JSON.parse(fs.readFileSync(RESULTS, "utf8")));
if (!flows.length) finish(didNotRun("no flow ran"), 1);
const text = walkReport(flows, { at: new Date(), bugList: BUG_LIST, notWalked: NOT_WALKED });
// A teardown that found a model answering fails the run even when every flow passed.
const teardownFailed = walked.status !== 0 && flows.every((f) => f.status !== "Failed");
finish(teardownFailed ? `${text}\nThe walk itself failed after the flows: read the run's output.` : text, flows.some((f) => f.status === "Failed") || teardownFailed ? 1 : 0);
