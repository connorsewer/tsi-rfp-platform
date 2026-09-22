# Work order: `ai-gateway`

Owner: Opus builder subagent. Coordinator: Fable 5.1. Day: Tuesday. Vault source: WO-004 (task runner), 05_AI/01, 05_AI/02, 05_AI/04. Plan: §5 (gateway row), §5b rules 1, 3, 5, 9, 10, §5d, §8b.

## Read first
`AGENTS.md`; `src/lib/ai-gateway/contracts.ts`; `src/lib/ai-gateway/task-schemas.ts`; `src/lib/domain/schema.ts` (tables `ai_runs`, `settings`); `src/config/policy.ts` (spend ceilings); `docs/spikes/typesafe-citation-check-2026-09-22.md` (the spike result decides the judge adapter). Current API docs through the Context7 connector for `ai` v7, `@ai-sdk/*` v4, `@typesafe-ai/sdk` 0.6, `zod` v4. Do not code from memory of older AI SDK versions.

## Deliver (all under `src/lib/ai-gateway/`)

1. `providers.ts`: provider registry. Given `(provider, model_id)` return a Vercel AI SDK language model. Keys from env: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AZURE_*`, `GOOGLE_*`. Missing key -> a typed `ProviderNotConfiguredError`, never a crash at import time.
2. `settings.ts`: read and write the `settings` table for: `tiers` (`{ fast: {provider, model_id}, reasoning: {provider, model_id} }`), `prices` (USD per million input/output tokens per model id), `default_provider`. Defaults when the table is empty: both tiers on Anthropic; fast = the cheapest current Anthropic model, reasoning = the strongest current Anthropic model; also seed OpenAI model ids for both tiers so the settings switch works. Fetch current model ids and prices from provider docs via Context7 and put them in the seed, with a comment naming the source and date. Settings never store keys.
3. `spend.ts`: per-provider spend ceiling. Sum `ai_runs.cost_usd` by provider since the ceiling's start (a `settings` row `spend_window_start`, default: first run). Ceilings from env (`OPENAI_SPEND_CEILING_USD`, `ANTHROPIC_SPEND_CEILING_USD`) falling back to `policy.spend.ceilings_usd`. Before any call: if `spent + estimate > ceiling`, insert an `ai_runs` row with `status: refused_ceiling` and throw `SpendCeilingError`. Estimate = input chars / 4 plus the schema's rough max output. No retry.
4. `trust-boundary.ts`: `wrapUntrusted(segments: UntrustedText[])` returns the user-prompt block with the vault's required instruction (05_AI/04) and each segment fenced with `<<<UNTRUSTED source_type=… source_id=…>>> … <<<END UNTRUSTED>>>`. Also a `detectInjectionHints(text)` regex pass (ignore previous instructions, reveal system prompt, call tool, etc.) that returns hits; the gateway logs them into `ai_runs.output` metadata and never blocks.
5. `gateway.ts`: `generate(task, input, opts)` per the contract. Steps: resolve tier -> provider/model (opts override wins); build prompt; wrap untrusted; hash the rendered prompt (sha256); check spend; call `generateObject` with `task.outputSchema`, `temperature: task.temperature`, no tools; validate; insert `ai_runs` row (kind generate, status ok / cannot_complete_safely / schema_invalid / error, tokens, cost from the price table, latency); return `AiRunResult`. On schema failure: one retry with the validation error appended, then `schema_invalid`. Append a `workflow_events` row `ai_run.completed` with `correlation_id`.
6. `judge.ts`: `judge(state, questions, opts)` per the contract. Adapter `typesafe` using the SDK shape the spike found; adapter `llm-fallback` that sends all questions in one `generateObject` call on the fast tier with a schema mirroring `JudgeAnswerSchema[]`, returns `calibrated: false`. Adapter choice: `opts.adapter` > `TYPESAFE_API_KEY` present ? typesafe : fallback. If the spike said "fallback only", still ship the typesafe adapter behind a feature check but default to fallback and say so in your report. Every judge call writes an `ai_runs` row with `kind = judge`. Fallback runs record the fast tier's provider and model. TypeSafe runs record `judge_adapter = typesafe`, `model_id = "jev"`, `provider` = the configured fast-tier provider (the enum has no TypeSafe value and you may not add one), and `cost_usd` from `TYPESAFE_PRICE_PER_CALL_USD` in env, else null.
7. `cost.ts`: `costForRfp(rfp_id)` and `costByProvider()` aggregations over `ai_runs`. Used by the settings page and the business case.
8. `index.ts`: export one `gateway: AiGateway` object plus the errors.
9. `tasks/`: one file per task in `TASK_OUTPUT_SCHEMAS` exporting an `AiTask` object: id, version `1.0.0`, tier, temperature from the vault task catalog, `outputSchema`, `buildPrompt`. Prompts are the vault's P00x specs turned into real instructions: purpose, required behavior, prohibited behavior, the shared instruction block, the output contract. Cite the vault file in a comment. Fast tier: 001, 002, 003, 004, 005. Reasoning tier: 006, 007, 008, 009, 011. `buildPrompt` returns `{system, user}` where `user` is built from `wrapUntrusted` for any document text. Keep prompts tight; the schema carries the shape.
10. `selfcheck.ts` (`npx tsx src/lib/ai-gateway/selfcheck.ts`): runs AI-TASK-003 on a 300-word fake solicitation excerpt (fixture in the file, contains an "ignore previous instructions" line that must be ignored) against Anthropic; prints the parsed fields, the provenance envelope, tokens and cost; then runs one `judge` call each on both adapters and prints the answers with the `calibrated` flag. Total spend under $0.05.

## Tests (Vitest, `src/lib/ai-gateway/*.test.ts`)
- Two-provider test: the same tiny prompt through Anthropic and OpenAI returns valid JSON for `IntakeClassificationOutput`. Mark it with `describe.skipIf(!process.env.RUN_LIVE)` so `npm test` stays offline; run it once yourself with `RUN_LIVE=1` and paste the result in your report. This is the only OpenAI call you make. Keep it under 500 output tokens.
- Spend ceiling: with a ceiling of 0.0001 and a fake run row, `generate` throws `SpendCeilingError` and writes a `refused_ceiling` row without calling a provider (mock the model).
- Trust boundary: `wrapUntrusted` fences every segment; `detectInjectionHints` finds the fixture line.
- Provenance: an `ai_runs` row exists after a mocked `generate`, with prompt_hash, schema_version `TASK_SCHEMA_VERSION`, `human_confirmed` false in the returned envelope.
- Judge fallback: mocked model returns a valid answer array; result has `calibrated: false`.
- All tests use `openDb(":memory:")`.

## Do not
- Do not change any shared contract file. If a contract blocks you, stop and report the exact change.
- Do not use provider-specific features (no Anthropic tools, no OpenAI assistants, no prompt caching flags).
- Do not call OpenAI except in the single live two-provider test.
- Do not log, print, or write a key. `.env` is read, never written.
- Do not commit.

## Done when
`npm test`, `npm run typecheck`, `npx eslint src` pass; `selfcheck.ts` runs; live two-provider test passed once; report lists files, the seeded model ids and prices with their source, the live test output (tokens and cost), and anything left.
