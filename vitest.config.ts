import { defineConfig } from "vitest/config";
import fs from "node:fs";
import path from "node:path";

/** The scanned-page tests run the real engine, a few hundred megabytes and a few seconds each: one file at a time, beside the rest. */
const SCANS = ["src/lib/ingest/passages/scan.test.ts", "src/lib/ingest/passages/ocr-job.test.ts", "src/lib/confidential/redact-engine.test.ts"];

/**
 * A test file that replaces a module, the environment, a global or the clock changes what every file after it in the
 * same worker would read, so it runs in a fresh module graph of its own. Every other file shares one graph per worker:
 * loading the app's modules again for each file was most of the unit run's time. A module-level value a test sets
 * through the app's own setter (the team zone, the policy values) is not caught here: reset it in src/test/setup.ts.
 */
const SHARED_STATE = /\bvi\.(mock|doMock|unmock|stubEnv|stubGlobal|spyOn|useFakeTimers|resetModules|setSystemTime)\b|process\.env/;
const ISOLATED = fs
  .globSync("src/**/*.test.{ts,tsx}", { cwd: __dirname })
  .filter((f) => !SCANS.includes(f) && SHARED_STATE.test(fs.readFileSync(path.join(__dirname, f), "utf8")));
// Found none: the files were not where this looked, and every mocking file would share a graph without a word.
if (ISOLATED.length === 0) throw new Error("vitest.config.ts found no test file that needs its own module graph; check the glob.");

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: ISOLATED, environment: "node", setupFiles: ["src/test/setup.ts"] } },
      { extends: true, test: { name: "unit-shared", include: ["src/**/*.test.{ts,tsx}"], exclude: [...SCANS, ...ISOLATED], isolate: false, environment: "node", setupFiles: ["src/test/setup.ts"] } },
      { extends: true, test: { name: "scans", include: SCANS, environment: "node", fileParallelism: false, setupFiles: ["src/test/setup.ts"] } },
    ],
  },
});
