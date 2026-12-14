import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * G-31. The browser checks: the built app on a throwaway UI fixture (scripts/fixture-server.sh), signed
 * in through the form, every visited page read by axe against tests/e2e/axe-baseline.json. No model key
 * reaches the server, so nothing spends; tests/e2e/teardown.ts fails the run if any AI run was logged.
 *
 *   npm run build && npm run e2e
 *
 * The run's directory and site password are made once, in the runner, and inherited by the workers and
 * the server; the password is never printed. PW_CHROMIUM points at a Chromium already on disk (a cloud
 * session's /opt/pw-browsers/chromium); without it Playwright uses the one `npx playwright install` put
 * in its cache.
 */
const port = Number(process.env.E2E_PORT ?? 3200);
if (!process.env.E2E_DIR) {
  process.env.E2E_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-e2e-"));
  // Made here, so teardown.ts removes it after a clean run; a directory the caller named is theirs.
  process.env.E2E_DIR_MADE = "1";
}
process.env.E2E_SITE_PASSWORD ??= `e2e-${crypto.randomBytes(12).toString("hex")}`;
const dir = process.env.E2E_DIR;
export const E2E = {
  baseURL: `http://127.0.0.1:${port}`,
  db: path.join(dir, "e2e.sqlite"),
  reviewLinkFile: path.join(dir, "review-link.txt"),
  formLinkFile: path.join(dir, "form-link.txt"),
  inviteFile: path.join(dir, "invite.txt"),
  neilInviteFile: path.join(dir, "invite-neil.txt"),
  seededFile: path.join(dir, "seeded.json"),
  storageState: path.join(dir, "signed-in.json"),
};

export default defineConfig({
  testDir: "tests/e2e",
  // Flake costs a CI run: one worker, in order, no retries, and every wait on something visible.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  globalTeardown: "./tests/e2e/teardown.ts",
  use: {
    baseURL: E2E.baseURL,
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  projects: [
    { name: "sign-in", testMatch: /sign-in\.setup\.ts/ },
    { name: "app", testMatch: /\.spec\.ts/, dependencies: ["sign-in"], use: { storageState: E2E.storageState } },
  ],
  webServer: {
    command: `scripts/fixture-server.sh ${port} ${E2E.db}`,
    url: `${E2E.baseURL}/api/health`,
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      // Live runs with sign-in on, Ask on and the enforced script policy; the run does too.
      SIGN_IN: "on",
      ASK: "on",
      ASK_BLOCKS: "on",
      CSP: "enforce",
      ASK_ACTS: "",
      // D-619: live hides the team features; the specs still cover their pages, and team-features.test.ts covers the switch off.
      TEAM_FEATURES: "on",
      SITE_PASSWORD: process.env.E2E_SITE_PASSWORD,
      ADMIN_PASSWORD: "",
      FIXTURE_SEED_EXTRA: "tests/e2e/seed.ts",
      E2E_REVIEW_LINK_FILE: E2E.reviewLinkFile,
      E2E_FORM_LINK_FILE: E2E.formLinkFile,
      E2E_INVITE_FILE: E2E.inviteFile,
      E2E_NEIL_INVITE_FILE: E2E.neilInviteFile,
      E2E_SEEDED_FILE: E2E.seededFile,
    },
  },
});
