import { and, eq, gte, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { SYSTEM_OWNER, currentCharge, isPerson } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiProvider, ModelTier, Via } from "@/lib/domain/enums";
import { JUDGE_ADAPTER } from "@/lib/domain/enums";
import { accounts, ai_runs } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { SpendCeilingError, type SpendScope } from "./contracts";
import { getSpendWindowStart } from "./settings";
import { dayInZone, startOfDayIn, teamZone, TSI_ZONE } from "@/lib/time/zone";
import { DAY_MS } from "@/lib/time/day";

type JudgeAdapter = (typeof JUDGE_ADAPTER)[number];

/**
 * Spend limits (work order item 3, D-178, D-182). One check, `ensureSpendAllowed`, runs before
 * every provider call: as model middleware before each step of a language-model call
 * (`./checked-model`) and directly before each embedding batch (`./embed`). It holds three limits,
 * checked in this order, so a refusal names the person's own week when that is what ran out:
 * - a person's own week: $20 for a writer, $50 for a super admin, $5 for a viewer;
 * - the pool: each provider's weekly ceiling, from env or the per-person amount times the seats;
 * - people's share: work anyone starts stops at 75% of the pool, so system work keeps the rest.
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

/** Working sign-ins the per-person allowance counts, by kind. */
export function aiSeatCounts(db: Db): { writers: number; superAdmins: number } {
  const rows = db
    .select({ role: accounts.role, n: sql<number>`count(*)` })
    .from(accounts)
    .where(and(inArray(accounts.role, ["writer", "super_admin"]), isNull(accounts.turned_off_at)))
    .groupBy(accounts.role)
    .all();
  const of = (role: string) => rows.find((r) => r.role === role)?.n ?? 0;
  return { writers: of("writer"), superAdmins: of("super_admin") };
}

/** People the per-person allowance counts: a working writer or super admin sign-in. At least one. */
export function aiSeats(db: Db): number {
  const { writers, superAdmins } = aiSeatCounts(db);
  return Math.max(1, writers + superAdmins);
}

/** A super admin's allowance is for a day and comes back at midnight on the team's clock; a writer's and a viewer's are for the week (D-207). */
export const DAYS_IN_POOL_WEEK = 7;

/**
 * The week's ceiling: the env override, else what the working sign-ins may spend between them (D-178),
 * else the policy's flat number. A writer counts for their week; a super admin for every day of the
 * week at their daily amount, so the pool is never what stops them before their own day does (D-207).
 */
export function ceilingFor(provider: AiProvider, db: Db = getDb()): number {
  const env = envCeiling(provider);
  if (env !== null) return env;
  const each = policy.spend.per_user_usd.value[provider];
  if (each !== undefined) {
    const { writers, superAdmins } = aiSeatCounts(db);
    // With no one signed in yet the pool is one person's, as before.
    return writers + superAdmins === 0 ? each : each * writers + Math.max(each, policy.spend.super_admin_usd.value * DAYS_IN_POOL_WEEK) * superAdmins;
  }
  return policy.spend.ceilings_usd.value[provider] ?? 0;
}

export function ceilingSource(provider: AiProvider): "env" | "per_user" | "policy" {
  if (envCeiling(provider) !== null) return "env";
  return policy.spend.per_user_usd.value[provider] !== undefined ? "per_user" : "policy";
}

/** Rough estimate: input chars / 4, plus a flat rough max-output-token allowance. */
export const ROUGH_MAX_OUTPUT_TOKENS = 2000;
/** About this many characters of English make one token, for every estimate made before a call. */
export const CHARS_PER_TOKEN = 4;

export function estimateInputTokens(promptText: string): number {
  return Math.ceil(promptText.length / CHARS_PER_TOKEN);
}

interface Price {
  input_per_million_usd: number;
  output_per_million_usd: number;
  cache_read_per_million_usd?: number;
  cache_write_per_million_usd?: number;
  long_prompt?: { over_input_tokens: number } & Omit<Price, "long_prompt">;
}

/** The prices a call of this many input tokens pays: a model priced by prompt length bills a long call at its long-prompt prices. */
function pricesFor(price: Price, inputTokens: number): Omit<Price, "long_prompt"> {
  return price.long_prompt && inputTokens > price.long_prompt.over_input_tokens ? price.long_prompt : price;
}

/** Pre-call ceiling estimate. An unpriced model estimates as Infinity so the ceiling refuses it: add a price in settings first. */
export function estimateCostUsd(
  inputTokens: number,
  outputTokens: number,
  price: Price | null,
): number {
  if (!price) return Number.POSITIVE_INFINITY;
  const p = pricesFor(price, inputTokens);
  // One division at the end, the order every estimate on a page used, so a figure is the same to the last digit wherever it is worked out.
  return (inputTokens * p.input_per_million_usd + outputTokens * p.output_per_million_usd) / 1_000_000;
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
  price: Price | null,
  cache: CacheTokens = { read: 0, write: 0 },
): number | null {
  if (!price) return null;
  const p = pricesFor(price, inputTokens);
  const read = Math.min(cache.read, inputTokens);
  const write = Math.min(cache.write, inputTokens - read);
  const plain = inputTokens - read - write;
  return (
    (plain / 1_000_000) * p.input_per_million_usd +
    (read / 1_000_000) * (p.cache_read_per_million_usd ?? p.input_per_million_usd) +
    (write / 1_000_000) * (p.cache_write_per_million_usd ?? p.input_per_million_usd) +
    (outputTokens / 1_000_000) * p.output_per_million_usd
  );
}

/**
 * D-158. The ceiling is a weekly allowance: spend counts from Monday 00:00 on
 * TSI's clock. A later stored start still wins, so a data pack (scripts/pack-hosted-data.ts)
 * restarts the count from the moment it was packed.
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

/** Jev reads have their own daily limit and never count against a ceiling or an allowance. */
const COUNTED = sql`coalesce(${ai_runs.judge_adapter}, '') != 'typesafe'`;

async function spentSince(db: Db, since: string, which: SQL | undefined): Promise<number> {
  const row = await db
    .select({ total: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(and(which, gte(ai_runs.generated_at, since), COUNTED))
    .get();
  return row?.total ?? 0;
}

/**
 * D-182. A person's allowance, one amount across every provider: a viewer's Ask allowance, a super
 * admin's own amount (a day's, D-207), or the per-person amount for a writer. `per_user_usd` is keyed by provider because it
 * sizes each provider's pool (D-178); a person still has the one $20, so the amounts are never
 * added: the largest one set is theirs. Someone with no account is the demo super admin (sign-in
 * off); a turned-off account has nothing.
 */
export function allowanceFor(db: Db, owner: string): number {
  const account = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, owner)).get();
  if (account?.off) return 0;
  if (account?.role === "viewer") return policy.spend.viewer_ask_usd.value;
  const writer = Math.max(0, ...Object.values(policy.spend.per_user_usd.value).map((usd) => usd ?? 0));
  return !account || account.role === "super_admin" ? Math.max(writer, policy.spend.super_admin_usd.value) : writer;
}

export type AllowancePeriod = "day" | "week";

/** D-207. How long a person's allowance lasts: a super admin's is a day, everyone else's a week. Someone with no account is the demo super admin. */
export function allowancePeriod(db: Db, owner: string): AllowancePeriod {
  const account = db.select({ role: accounts.role }).from(accounts).where(eq(accounts.actor_id, owner)).get();
  return !account || account.role === "super_admin" ? "day" : "week";
}

/** Where a person's count starts: this week's start, or for a day allowance today's on the team's clock, whichever is later; a stored later start still wins. */
export function personWindowStart(stored: string | null | undefined, period: AllowancePeriod, now: Date = new Date()): string {
  const week = spendWindowStart(stored, now);
  if (period === "week") return week;
  const day = startOfDayIn(now, teamZone(), 0).toISOString();
  return day > week ? day : week;
}

/** When a person's allowance starts again: midnight on the team's clock for a day allowance, else next Monday 00:00 (D-158). */
export function personResetsAt(period: AllowancePeriod, now: Date = new Date()): string {
  return period === "day" ? startOfDayIn(now, teamZone(), 1).toISOString() : weekStart(new Date(weekStart(now).getTime() + 8 * DAY_MS)).toISOString();
}

/** D-182. The share of each pool kept for system work, between 0 and 1. */
export const systemReserve = () => Math.min(Math.max(policy.spend.system_reserve_share.value, 0), 1);

/**
 * D-506. True when this week's spend on `provider` has reached the part of its pool people may use, so
 * only the system reserve is left. Work the system starts on its own that can wait (first drafts) stops
 * here, so reading files always keeps the reserve.
 */
export async function onlyReserveLeft(provider: AiProvider, db: Db = getDb()): Promise<boolean> {
  const since = spendWindowStart(await getSpendWindowStart(db));
  const spent = await spentSince(db, since, eq(ai_runs.provider, provider));
  return spent >= ceilingFor(provider, db) * (1 - systemReserve());
}

/** What each owner has spent since `since`, the providers added together, most first. For Settings › System. */
export function spendByOwner(db: Db, since: string): Array<{ owner: string; usd: number; runs: number }> {
  return db
    .select({ owner: ai_runs.spend_owner, usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)`, runs: sql<number>`count(*)` })
    .from(ai_runs)
    .where(and(gte(ai_runs.generated_at, since), COUNTED, ne(ai_runs.status, "refused_ceiling")))
    .groupBy(ai_runs.spend_owner)
    .all()
    .sort((a, b) => b.usd - a.usd || a.owner.localeCompare(b.owner));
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
  /** D-182. Who the call is charged to, and how its act arrived. Left out, the work in progress's own (`@/lib/domain/charge`). */
  spend_owner?: string;
  via?: Via | null;
}

/** Who a call is charged to: what its caller names, else whoever the work in progress runs for. */
export function chargeOf(ctx: { spend_owner?: string; via?: Via | null }): { spend_owner: string; via: Via | null } {
  const ambient = currentCharge();
  return { spend_owner: ctx.spend_owner ?? ambient.owner, via: ctx.via !== undefined ? ctx.via : ambient.via };
}

interface Refusal {
  scope: SpendScope;
  spent: number;
  limit: number;
  period?: AllowancePeriod;
}

const REFUSED: Record<SpendScope, (provider: AiProvider, owner: string, period?: AllowancePeriod) => string> = {
  pool: (provider) => `Spend ceiling for ${provider}`,
  people: (provider) => `People's share of the ${provider} pool (the rest is kept for system work)`,
  person: (_provider, owner, period) => `${owner}'s allowance ${period === "day" ? "today" : "this week"}, all providers`,
};

/**
 * The one spend check (D-182). Throws `SpendCeilingError` (and records a `refused_ceiling` ai_runs
 * row) when the call would cross, for work a person starts, their own week first; then the pool;
 * then, for work anyone starts, people's share of the pool. No retry: the caller must not call the
 * provider. An unpriced model estimates as Infinity, so the pool refuses it whoever asks: no one's
 * week is the reason.
 */
export async function ensureSpendAllowed(
  provider: AiProvider,
  estimateUsd: number,
  ctx: SpendCheckContext,
  db: Db = getDb(),
): Promise<void> {
  const charge = chargeOf(ctx);
  const owner = charge.spend_owner;
  const stored = await getSpendWindowStart(db);
  const since = spendWindowStart(stored);
  const pool = ceilingFor(provider, db);
  const over = (spent: number, limit: number) => spent + estimateUsd > limit;

  let refusal: Refusal | null = null;
  // An unpriced model's estimate is Infinity: that is the pool's refusal, not anyone's week.
  if (isPerson(owner) && Number.isFinite(estimateUsd)) {
    const allowance = allowanceFor(db, owner);
    const period = allowancePeriod(db, owner);
    const mine = await spentSince(db, personWindowStart(stored, period), eq(ai_runs.spend_owner, owner));
    if (over(mine, allowance)) refusal = { scope: "person", spent: mine, limit: allowance, period };
  }
  if (!refusal) {
    const all = await spentSince(db, since, eq(ai_runs.provider, provider));
    if (over(all, pool)) refusal = { scope: "pool", spent: all, limit: pool };
  }
  if (!refusal && owner !== SYSTEM_OWNER) {
    const share = pool * (1 - systemReserve());
    const started = await spentSince(db, since, and(eq(ai_runs.provider, provider), ne(ai_runs.spend_owner, SYSTEM_OWNER)));
    if (over(started, share)) refusal = { scope: "people", spent: started, limit: share };
  }
  if (!refusal) return;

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
    error: `${REFUSED[refusal.scope](provider, owner, refusal.period)}: ${refusal.spent.toFixed(4)} + est ${estimateUsd.toFixed(4)} > ${refusal.limit.toFixed(4)} USD`,
    spend_owner: owner,
    via: charge.via,
  });

  throw new SpendCeilingError(provider, refusal.spent, refusal.limit, refusal.scope, refusal.period);
}


/**
 * Jev reads were neither counted against a ceiling nor capped, and a 150-question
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

export function jevCallsToday(db: Db, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(ai_runs)
    .where(and(eq(ai_runs.judge_adapter, "typesafe"), eq(ai_runs.status, "ok"), gte(ai_runs.generated_at, since)))
    .get();
  return row?.n ?? 0;
}

/** The reads library batch work may use in 24 hours: the limit less the share kept for live RFP work. */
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

/** What one read cost: a set price per call when configured, else its input tokens at the list price. */
export function jevCostUsd(inputTokens: number): number {
  const perCall = process.env.TYPESAFE_PRICE_PER_CALL_USD;
  if (perCall) return Number(perCall);
  const perMtok = process.env.TYPESAFE_PRICE_PER_MTOK_USD ? Number(process.env.TYPESAFE_PRICE_PER_MTOK_USD) : JEV_USD_PER_MTOK;
  return (inputTokens * perMtok) / 1_000_000;
}
