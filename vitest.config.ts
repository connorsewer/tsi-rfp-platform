import { defineConfig } from "vitest/config";
import path from "node:path";

/** The scanned-page tests run the real engine, a few hundred megabytes and a few seconds each: one file at a time, beside the rest. */
const SCANS = ["src/lib/ingest/passages/scan.test.ts", "src/lib/ingest/passages/ocr-job.test.ts", "src/lib/confidential/redact-engine.test.ts"];

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    projects: [
      { extends: true, test: { name: "unit", include: ["src/**/*.test.{ts,tsx}"], exclude: SCANS, environment: "node", setupFiles: ["src/test/setup.ts"] } },
      { extends: true, test: { name: "scans", include: SCANS, environment: "node", fileParallelism: false, setupFiles: ["src/test/setup.ts"] } },
    ],
  },
});
