import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { generate } from "./gateway";
import { intakeClassifierTask } from "./tasks/intake-classifier";

/**
 * Two-provider test (work order "Tests"): the same tiny prompt through Anthropic and
 * OpenAI returns valid JSON for IntakeClassificationOutput. This is the only test file
 * that calls a real provider — and the only OpenAI call in the whole module. Offline
 * `npm test` never runs it; run once with `RUN_LIVE=1 npx vitest run src/lib/ai-gateway/gateway.live.test.ts`.
 */
// A fresh clone has no .env; the suite is skipped then, so loading it must not throw.
if (existsSync(".env")) process.loadEnvFile(".env");

const input = {
  message: { source_object_type: "email" as const, source_object_id: "live-test", text: "Subject: RFP for janitorial services. We are not a fit for accounts receivable work." },
  attachment_names: [],
  known_line_of_business: ["ARM"],
  known_intake_candidates: [],
};

describe.skipIf(!process.env.RUN_LIVE)("gateway.generate (live, two-provider)", () => {
  it("returns valid JSON from Anthropic", async () => {
    const db = openDb(":memory:");
    const result = await generate(intakeClassifierTask, input, { rfp_id: null, correlation_id: "live-anthropic", provider: "anthropic" }, db);
    expect(result.output.status).toBeDefined();
    console.log("anthropic:", result.provenance.model_id, result.usage);
  });

  it("returns valid JSON from OpenAI", async () => {
    const db = openDb(":memory:");
    const result = await generate(intakeClassifierTask, input, { rfp_id: null, correlation_id: "live-openai", provider: "openai", model_id: "gpt-5-nano" }, db);
    expect(result.output.status).toBeDefined();
    console.log("openai:", result.provenance.model_id, result.usage);
  });
});
