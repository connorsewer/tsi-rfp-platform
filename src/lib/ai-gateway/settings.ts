import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import type { AiProvider, ModelTier } from "@/lib/domain/enums";
import { settings } from "@/lib/domain/schema";

/**
 * Settings (work order item 2). Reads/writes the `settings` table. Never stores keys —
 * those come from env only (providers.ts).
 */
export interface TierConfig {
  provider: AiProvider;
  model_id: string;
}
export type Tiers = Record<ModelTier, TierConfig>;

export interface PriceEntry {
  input_per_million_usd: number;
  output_per_million_usd: number;
}
/** Keyed by model_id. */
export type PriceTable = Record<string, PriceEntry>;

const KEYS = {
  tiers: "ai_gateway.tiers",
  prices: "ai_gateway.prices",
  spend_window_start: "ai_gateway.spend_window_start",
} as const;

/**
 * Seed model ids and prices, per model_id. Source and date named per task instructions.
 *
 * Anthropic model ids + pricing: https://platform.claude.com/docs/en/about-claude/models/overview
 * and https://platform.claude.com/docs/en/about-claude/pricing, fetched 2026-09-21.
 *   - fast = cheapest current (non-retired) Anthropic model: Claude Haiku 4.5 ($1 / $5 per MTok).
 *   - reasoning = strongest current Anthropic model: Claude Fable 5.1, "for demanding reasoning
 *     and long-horizon agentic work" ($10 / $50 per MTok).
 * OpenAI model ids + pricing: https://developers.openai.com/api/docs/pricing, fetched 2026-09-21.
 *   - fast = gpt-5-nano ($0.05 / $0.40 per MTok), reasoning = gpt-6-astra ($10 / $50 per MTok).
 *   Seeded so the settings-page provider switch has a model id and a price without a live fetch.
 */
export const DEFAULT_TIERS: Tiers = {
  fast: { provider: "anthropic", model_id: "claude-haiku-4-5-20251001" },
  reasoning: { provider: "anthropic", model_id: "claude-fable-5-1" },
};
export const DEFAULT_OPENAI_TIERS: Tiers = {
  fast: { provider: "openai", model_id: "gpt-5-nano" },
  reasoning: { provider: "openai", model_id: "gpt-6-astra" },
};
export const DEFAULT_PRICES: PriceTable = {
  "claude-haiku-4-5-20251001": { input_per_million_usd: 1, output_per_million_usd: 5 },
  "claude-fable-5-1": { input_per_million_usd: 10, output_per_million_usd: 50 },
  "gpt-5-nano": { input_per_million_usd: 0.05, output_per_million_usd: 0.4 },
  "gpt-6-astra": { input_per_million_usd: 10, output_per_million_usd: 50 },
};

async function readSetting<T>(db: Db, key: string): Promise<T | undefined> {
  const row = await db.select().from(settings).where(eq(settings.key, key)).get();
  return row?.value as T | undefined;
}

async function writeSetting(db: Db, key: string, value: unknown): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value, updated_at: new Date().toISOString() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updated_at: new Date().toISOString() } });
}

/** Reads `tiers`, seeding both tiers on Anthropic (plus an OpenAI price seed) when the table is empty. */
export async function getTiers(db: Db = getDb()): Promise<Tiers> {
  const existing = await readSetting<Tiers>(db, KEYS.tiers);
  if (existing) return existing;
  // Seed follows AI_DEFAULT_PROVIDER (D-011: OpenAI while the Anthropic account has no credit).
  const seed = process.env.AI_DEFAULT_PROVIDER === "openai" ? DEFAULT_OPENAI_TIERS : DEFAULT_TIERS;
  await writeSetting(db, KEYS.tiers, seed);
  // Seed the price table (with OpenAI entries) at the same time, so the settings-page
  // provider switch has somewhere to read an OpenAI model id and price from.
  await getPrices(db);
  return seed;
}

export async function setTiers(tiers: Tiers, db: Db = getDb()): Promise<void> {
  await writeSetting(db, KEYS.tiers, tiers);
}

export async function getPrices(db: Db = getDb()): Promise<PriceTable> {
  const existing = await readSetting<PriceTable>(db, KEYS.prices);
  if (existing) return existing;
  await writeSetting(db, KEYS.prices, DEFAULT_PRICES);
  return DEFAULT_PRICES;
}

export async function setPrices(prices: PriceTable, db: Db = getDb()): Promise<void> {
  await writeSetting(db, KEYS.prices, prices);
}

export function priceFor(prices: PriceTable, modelId: string): PriceEntry | null {
  return prices[modelId] ?? null;
}

/** The seeded model id for a provider and tier, or null where there is no seed (Azure deployments are named per account). */
export function defaultModelFor(provider: AiProvider, tier: ModelTier): string | null {
  if (provider === "anthropic") return DEFAULT_TIERS[tier].model_id;
  if (provider === "openai") return DEFAULT_OPENAI_TIERS[tier].model_id;
  return null;
}

/** Model id families that obviously belong to someone else. Azure deployment names are free text, so Azure is never refused. */
const FOREIGN_MODELS: Partial<Record<AiProvider, RegExp>> = {
  anthropic: /^(gpt-|o\d|chatgpt|gemini)/i,
  openai: /^(claude|gemini)/i,
  google: /^(claude|gpt-|o\d|chatgpt)/i,
};

const PROVIDER_NAME: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI", azure: "Azure", google: "Google" };

/** A sentence saying why this model id cannot run on this provider, or null when it may. */
export function modelMismatch(provider: AiProvider, model_id: string, tier: ModelTier): string | null {
  if (!FOREIGN_MODELS[provider]?.test(model_id.trim())) return null;
  const suggested = defaultModelFor(provider, tier);
  return `${model_id} does not run on ${PROVIDER_NAME[provider]}.${suggested ? ` The ${PROVIDER_NAME[provider]} default for this tier is ${suggested}.` : ""}`;
}

/** Spend window start (spend.ts). A `settings` row; default is the first `ai_runs` row's timestamp. */
export async function getSpendWindowStart(db: Db = getDb()): Promise<string | undefined> {
  return readSetting<string>(db, KEYS.spend_window_start);
}

export async function setSpendWindowStart(iso: string, db: Db = getDb()): Promise<void> {
  await writeSetting(db, KEYS.spend_window_start, iso);
}
