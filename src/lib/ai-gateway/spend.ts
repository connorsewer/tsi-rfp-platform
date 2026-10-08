import { and, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiProvider, ModelTier } from "@/lib/domain/enums";
import { JUDGE_ADAPTER } from "@/lib/domain/enums";
import { accounts, ai_runs } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { SpendCeilingError } from "./contracts";
import { getSpendWindowStart } from "./settings";
import { dayInZone, startOfDayIn, TSI_ZONE } from "@/lib/time/zone";

type JudgeAdapter = (typeof JUDGE_ADAPTER)[number];

/**
 * Per-provider spend ceiling (work order item 3). Ceilings from env, falling back to
 * `policy.spend.ceilings_usd`. Checked before every real provider call (generate.ts and
 * judge.ts's llm-fallback adapter — the top-level build note: "a spend check happens
 * before any provider call").
 */
const ENV_CEILING_VAR: Partial<Record<AiProvider, string>> = {
  openai: "OPENAI_SPEND_CEILING_USD",
  anthropic: "ANTHROPIC_SPEND_CEILING_USD",
};

const envCeiling = (provider: AiProvider): number | null => {
  const envVar = ENV_CEILING_VAR[provider];
  const envVal = envVar ? process.env[envVar] : undefined;
  return envVal !== undefined && envVal !== "" ? Number(envVal) : null;
};

/** People the per-person allowance counts: a working writer or super admin sign-in. At least one. */
export function aiSeats(db: Db): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(accounts)
    .where(and(inArray(accounts.role, ["writer", "super_admin"]), isNull(accounts.turned_off_at)))
    .get();
  return Math.max(1, row?.n ?? 0);
}

/** The week's ceiling: the env override, else the per-person allowance times the seats (D-178), else the policy's flat number. */
export function ceilingFor(provider: AiProvider, db: Db = getDb()): number {
  const env = envCeiling(provider);
  if (env !== null) return env;
  const each = policy.spend.per_user_usd.value[provider];
  if (each !== undefined) return each * aiSeats(db);
  return policy.spend.ceilings_usd.value[provider] ?? 0;
}

/** Where `ceilingFor` got its number. */
export function ceilingSource(provider: AiProvider): "env" | "per_user" | "policy" {
  if (envCeiling(provider) !== null) return "env";
  return policy.spend.per_user_usd.value[provider] !== undefined ? "per_user" : "policy";
}

/** Rough estimate: input chars / 4, plus a flat rough max-output-token allowance. */
export const ROUGH_MAX_OUTPUT_TOKENS = 2000;

export function estimateInputTokens(promptText: string): number {
  return Math.ceil(promptText.length / 4);
}

/** Pre-call ceiling estimate. An unpriced model estimates as Infinity so the ceiling refuses it: add a price in settings first (day-1 review R3). */
export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  price: { input_per_million_usd: number; output_per_million_usd: number } | null,
): number {
  if (!price) return Number.POSITIVE_INFINITY;
  return (inputTokens / 1_000_000) * price.input_per_million_usd + (outputTokens / 1_000_000) * price.output_per_million_usd;
}

/** Tokens the provider read from or wrote to its prompt cache (D-128). Both are inside the input count. */
export interface CacheTokens {
  read: number;
  write: number;
}

/**
 * For the persisted `ai_runs.cost_usd`: null when the model is unpriced (contract requires this, not 0).
 * D-128: cached reads and cache writes bill at their own prices where the table has them, and at the
 * input price where it doesn't, so an unknown cache price never under-counts against the ceiling.
 */
export function actualCostUsd(
  inputTokens: number,
  outputTokens: number,
  price: { input_per_million_usd: number; output_per_million_usd: number; cache_read_per_million_usd?: number; cache_write_per_million_usd?: number } | null,
  cache: CacheTokens = { read: 0, write: 0 },
): number | null {
  if (!price) return null;
  const read = Math.min(cache.read, inputTokens);
  const write = Math.min(cache.write, inputTokens - read);
  const plain = inputTokens - read - write;
  return (
    (plain / 1_000_000) * price.input_per_million_usd +
    (read / 1_000_000) * (price.cache_read_per_million_usd ?? price.input_per_million_usd) +
    (write / 1_000_000) * (price.cache_write_per_million_usd ?? price.input_per_million_usd) +
    (outputTokens / 1_000_000) * price.output_per_million_usd
  );
}

/**
 * D-158 (Connor, 1 Oct). The ceiling is a weekly allowance: spend counts from Monday 00:00 on
 * TSI's clock. A later stored start still wins, so a data pack (scripts/pack-hosted-data.ts)
 * restarts the count from the moment it was packed. Before this the count ran from the first
 * ai_runs row ever, so a ceiling once reached stayed reached.
 */
export function weekStart(now: Date = new Date()): Date {
  const weekday = new Date(`${dayInZone(now, TSI_ZONE)}T00:00:00Z`).getUTCDay();
  return startOfDayIn(now, TSI_ZONE, -((weekday + 6) % 7));
}

/** Where the ceiling's count starts now: this week's Monday, or the stored start when that is later. */
export function spendWindowStart(stored: string | null | undefined, now: Date = new Date()): string {
  const week = weekStart(now).toISOString();
  return stored && stored > week ? stored : week;
}

async function windowStart(db: Db): Promise<string> {
  return spendWindowStart(await getSpendWindowStart(db));
}

async function spentSince(db: Db, provider: AiProvider, since: string): Promise<number> {
  const row = await db
    .select({ total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(eq(ai_runs.provider, provider), gte(ai_runs.generated_at, since), sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`))
    .get();
  return row?.total ?? 0;
}

export interface SpendCheckContext {
  rfp_id: string | null;
  correlation_id: string;
  task_id: string;
  task_version: string;
  kind: "generate" | "judge" | "embed";
  model_id: string;
  tier?: ModelTier | null;
  judge_adapter?: JudgeAdapter | null;
  prompt_hash: string;
  schema_version: string;
}

/**
 * Throws `SpendCeilingError` (and records a `refused_ceiling` ai_runs row) when
 * `spent + estimate > ceiling`. No retry — the caller must not call the provider.
 */
export async function ensureSpendAllowed(
  provider: AiProvider,
  estimateUsd: number,
  ctx: SpendCheckContext,
  db: Db = getDb(),
): Promise<void> {
  const ceiling = ceilingFor(provider, db);
  const since = await windowStart(db);
  const spent = await spentSince(db, provider, since);
  if (spent + estimateUsd <= ceiling) return;

  await db.insert(ai_runs).values({
    rfp_id: ctx.rfp_id,
    correlation_id: ctx.correlation_id,
    task_id: ctx.task_id,
    task_version: ctx.task_version,
    kind: ctx.kind,
    provider,
    model_id: ctx.model_id,
    tier: ctx.tier ?? null,
    judge_adapter: ctx.judge_adapter ?? null,
    prompt_hash: ctx.prompt_hash,
    schema_version: ctx.schema_version,
    retrieval_snapshot_id: null,
    source_reference_ids: [],
    input_tokens: 0,
    output_tokens: 0,
    cost_usd: 0,
    latency_ms: 0,
    status: "refused_ceiling",
    output: null,
    error: `Spend ceiling for ${provider}: ${spent.toFixed(4)} + est ${estimateUsd.toFixed(4)} > ${ceiling} USD`,
  });

  throw new SpendCeilingError(provider, spent, ceiling);
}

// ------------------------------------------------------------ Jev (TypeSafe) meter

/**
 * AI plan phase 1. Jev reads were neither counted against a ceiling nor capped, and a 150-question
 * RFP makes a few thousand of them. TypeSafe publishes no per-call price here, so the cap counts
 * calls: every Jev read in the last 24 hours, cached reads excluded (they make no call).
 */
export class JudgeCallLimitError extends Error {
  constructor(
    public calls: number,
    public limit: number,
  ) {
    super(`Jev daily read limit: ${calls} of ${limit} reads in the last 24 hours`);
    this.name = "JudgeCallLimitError";
  }
}

export function jevDailyLimit(): number {
  const env = process.env.TYPESAFE_DAILY_CALL_LIMIT;
  return env !== undefined && env !== "" ? Number(env) : policy.spend.jev_daily_calls.value;
}

/** Jev reads made in the last 24 hours. */
export function jevCallsToday(db: Db, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(ai_runs)
    .where(and(eq(ai_runs.judge_adapter, "typesafe"), eq(ai_runs.status, "ok"), gte(ai_runs.generated_at, since)))
    .get();
  return row?.n ?? 0;
}

/** Jev audit. The reads library batch work may use in 24 hours: the limit less the share kept for live RFP work. */
export function jevBatchLimit(): number {
  const reserve = Math.min(Math.max(policy.spend.jev_live_reserve.value, 0), 1);
  return Math.floor(jevDailyLimit() * (1 - reserve));
}

/**
 * Throws `JudgeCallLimitError` when the day's Jev reads are used up. Batch work (library cleanup,
 * scripts, evals) stops earlier, at `jevBatchLimit`, so it can never leave live drafting unchecked.
 */
export function ensureJevAllowed(db: Db, batch = false): void {
  const limit = batch ? jevBatchLimit() : jevDailyLimit();
  const calls = jevCallsToday(db);
  if (calls >= limit) throw new JudgeCallLimitError(calls, limit);
}

/** TypeSafe charges per input token; output is free. jev-1.13 list price, docs.typesafe.ai/models (27 Sep 2026). */
export const JEV_USD_PER_MTOK = 0.042;

/** Jev audit. What one read cost: a set price per call when configured, else its input tokens at the list price. */
export function jevCostUsd(inputTokens: number): number {
  const perCall = process.env.TYPESAFE_PRICE_PER_CALL_USD;
  if (perCall) return Number(perCall);
  const perMtok = process.env.TYPESAFE_PRICE_PER_MTOK_USD ? Number(process.env.TYPESAFE_PRICE_PER_MTOK_USD) : JEV_USD_PER_MTOK;
  return (inputTokens * perMtok) / 1_000_000;
}
