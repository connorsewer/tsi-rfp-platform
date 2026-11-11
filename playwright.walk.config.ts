import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import { linkData, walkRefusal } from "./src/lib/walk/guard";

/**
 * D-428, part 2. The weekly walk of the main flows: the built app on a throwaway UI fixture in a new
 * temp folder, walked through each main flow with odd input. Never in CI, never against live: the server
 * is started here on 127.0.0.1 and nothing else is accepted. Run it with `npm run walk` (scripts/walk.ts),
 * which builds, refuses to start with a provider key in the environment, and writes the report.
 *
 * A flow that fails is tried once more: failed once and then passed is "Look at this", failed twice is
 * "Failed". Sign-in is the browser checks' own (tests/e2e/sign-in.setup.ts).
 */
const port = Number(process.env.WALK_PORT ?? 3300);
if (!process.env.E2E_DIR) {
  process.env.E2E_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "signet-walk-"));
  process.env.E2E_DIR_MADE = "1";
}
process.env.E2E_SITE_PASSWORD ??= `walk-${crypto.randomBytes(12).toString("hex")}`;
process.env.E2E_PORT = String(port);
const dir = process.env.E2E_DIR;
export const WALK = {
  dir,
  baseURL: `http://127.0.0.1:${port}`,
  db: path.join(dir, "e2e.sqlite"),
  results: process.env.WALK_RESULTS ?? path.join(dir, "results.json"),
  storageState: path.join(dir, "signed-in.json"),
};

// Before anything starts, the server included (Playwright starts it before any global setup): refuse what
// the walk must not do, and point data/ into the temp folder.
const refused = walkRefusal(process.env, WALK) ?? linkData(dir);
if (refused) throw new Error(refused);

export default defineConfig({
  workers: 1,
  fullyParallel: false,
  retries: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"], ["json", { outputFile: WALK.results }]],
  outputDir: "walk-results",
  globalTeardown: "./tests/walk/teardown.ts",
  use: {
    baseURL: WALK.baseURL,
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
    trace: "off",
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  projects: [
    { name: "sign-in", testDir: "tests/e2e", testMatch: /sign-in\.setup\.ts/ },
    { name: "walk", testDir: "tests/walk", testMatch: /\.walk\.ts/, dependencies: ["sign-in"], use: { storageState: WALK.storageState } },
  ],
  webServer: {
    command: `scripts/fixture-server.sh ${port} ${WALK.db}`,
    url: `${WALK.baseURL}/api/health`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      SIGN_IN: "on",
      ASK: "on",
      CSP: "enforce",
      SITE_PASSWORD: process.env.E2E_SITE_PASSWORD,
      ADMIN_PASSWORD: "",
      FIXTURE_SEED_EXTRA: "tests/walk/seed.ts",
      E2E_REVIEW_LINK_FILE: path.join(dir, "review-link.txt"),
      E2E_SEEDED_FILE: path.join(dir, "seeded.json"),
      // Nothing reaches a model or the outside: no keys (fixture-server.sh clears them), every provider
      // pointed at a closed port, and no proxy.
      OPENAI_BASE_URL: "http://127.0.0.1:9/v1",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9/v1",
      HTTPS_PROXY: "",
      HTTP_PROXY: "",
      https_proxy: "",
      http_proxy: "",
    },
  },
});
