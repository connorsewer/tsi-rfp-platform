import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { getDb } from "@/lib/domain/db";
import { MODEL_TIER, type AiProvider, type ModelTier } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { settings } from "@/lib/domain/schema";
import { putSetting } from "@/lib/settings/put";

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
  /** D-128: what a prompt-cache read costs. Unset bills cached reads at the input price. */
  cache_read_per_million_usd?: number;
  /** D-128: what writing the prompt cache costs (Anthropic, 5 minutes; OpenAI lists one too). Unset bills it at the input price. */
  cache_write_per_million_usd?: number;
  /** A model priced by prompt length (Haiku 5.5): a call whose input is over `over_input_tokens` bills every token at these prices. */
  long_prompt?: { over_input_tokens: number; input_per_million_usd: number; output_per_million_usd: number; cache_read_per_million_usd?: number; cache_write_per_million_usd?: number };
}
/** Keyed by model_id. */
export type PriceTable = Record<string, PriceEntry>;

const KEYS = {
  tiers: "ai_gateway.tiers",
  prices: "ai_gateway.prices",
  spend_window_start: "ai_gateway.spend_window_start",
} as const;

/**
 * The models the settings picker offers, with prices per model_id. Source and date named per model.
 *
 * Anthropic: https://platform.claude.com/docs/en/about-claude/pricing, fetched 2026-09-25 (D-128).
 *   Haiku 4.5 is the cheapest current model; Sonnet 5 and Opus 5.5 sit between; Fable 5.1 is the strongest.
 *   Cache reads and 5-minute cache writes carry their own prices (Opus 5.5 reads at 0.05x, Fable 5.1 at 0.025x).
 *   Sonnet 5.5 (fetched 2026-10-05) costs what Sonnet 5 does; Sonnet 5 is now a legacy model. Its cache reads
 *   are 0.05x ($0.10), fetched 2026-10-12.
 *   Haiku 5.5 (fetched 2026-10-12) is priced by prompt length: $0.10 / $0.50 up to 100,000 input tokens, five
 *   times that above it. Opus 5.6 and Sonnet 5.6 cost what the 5.5 models do; picker only.
 * OpenAI: https://developers.openai.com/api/docs/pricing (standard tier), fetched 2026-09-22.
 *   GPT-6 Luna ($0.10 / $0.50) is the fast tier and GPT-6 Sol ($2 / $10) the reasoning tier (D-015).
 *   GPT-6 Astra is retired from this app; its old ai_runs rows keep the cost they recorded.
 *   GPT-6.1 Sol keeps GPT-6 Sol's $2 / $10 (fetched 2026-09-30). It is in the picker only: the reasoning
 *   tier stays on GPT-6 Sol until a person switches it. There is no GPT-6.1 Luna on our key yet.
 *   GPT-6.1 Terra ($1 / $5, cached input $0.05, fetched 2026-11-02) sits between Luna and Sol, at half Sol's
 *   price. Picker only.
 *   Fable 5.2, GPT-6.2 Sol, GPT-6.2 Astra and GPT-6.3 Astra are picker only. GPT-5 nano is shut down and left the picker.
 * Azure deployment names are per account and Google has no seed, so both take a typed model id.
 */
export interface CatalogModel extends PriceEntry {
  model_id: string;
  label: string;
}
export const MODEL_CATALOG: Record<AiProvider, CatalogModel[]> = {
  anthropic: [
    {
      model_id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      input_per_million_usd: 0.1,
      output_per_million_usd: 0.5,
      cache_read_per_million_usd: 0.01,
      cache_write_per_million_usd: 0.125,
      long_prompt: { over_input_tokens: 100_000, input_per_million_usd: 0.5, output_per_million_usd: 2.5, cache_read_per_million_usd: 0.05, cache_write_per_million_usd: 0.625 },
    },
    { model_id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", input_per_million_usd: 1, output_per_million_usd: 5, cache_read_per_million_usd: 0.1, cache_write_per_million_usd: 1.25 },
    { model_id: "claude-sonnet-5", label: "Claude Sonnet 5", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.2, cache_write_per_million_usd: 2.5 },
    { model_id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.1, cache_write_per_million_usd: 2.5 },
    { model_id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.1, cache_write_per_million_usd: 2.5 },
    { model_id: "claude-opus-5-5", label: "Claude Opus 5.5", input_per_million_usd: 4, output_per_million_usd: 20, cache_read_per_million_usd: 0.2, cache_write_per_million_usd: 5 },
    { model_id: "claude-opus-5-6", label: "Claude Opus 5.6", input_per_million_usd: 4, output_per_million_usd: 20, cache_read_per_million_usd: 0.2, cache_write_per_million_usd: 5 },
    { model_id: "claude-fable-5-1", label: "Claude Fable 5.1", input_per_million_usd: 10, output_per_million_usd: 50, cache_read_per_million_usd: 0.25, cache_write_per_million_usd: 12.5 },
    { model_id: "claude-fable-5-2", label: "Claude Fable 5.2", input_per_million_usd: 8, output_per_million_usd: 40, cache_read_per_million_usd: 0.2, cache_write_per_million_usd: 10 },
  ],
  // Cached input and cache writes from developers.openai.com/api/docs/pricing (Standard, short context), read 8 Oct 2026; GPT-6.1 Terra read 2 Nov 2026; GPT-6.2 read 18 Nov 2026.
  openai: [
    { model_id: "gpt-6-luna", label: "GPT-6 Luna", input_per_million_usd: 0.1, output_per_million_usd: 0.5, cache_read_per_million_usd: 0.01, cache_write_per_million_usd: 0.125 },
    { model_id: "gpt-6-sol", label: "GPT-6 Sol", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.2, cache_write_per_million_usd: 2.5 },
    { model_id: "gpt-6.1-sol", label: "GPT-6.1 Sol", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.1, cache_write_per_million_usd: 2.5 },
    { model_id: "gpt-6.1-terra", label: "GPT-6.1 Terra", input_per_million_usd: 1, output_per_million_usd: 5, cache_read_per_million_usd: 0.05, cache_write_per_million_usd: 1.25 },
    { model_id: "gpt-6.2-sol", label: "GPT-6.2 Sol", input_per_million_usd: 2, output_per_million_usd: 10, cache_read_per_million_usd: 0.1, cache_write_per_million_usd: 2.5 },
    { model_id: "gpt-6.2-astra", label: "GPT-6.2 Astra", input_per_million_usd: 8, output_per_million_usd: 40, cache_read_per_million_usd: 0.4, cache_write_per_million_usd: 10 },
    {
      model_id: "gpt-6.3-astra",
      label: "GPT-6.3 Astra",
      input_per_million_usd: 8,
      output_per_million_usd: 40,
      cache_read_per_million_usd: 0.4,
      cache_write_per_million_usd: 10,
      long_prompt: { over_input_tokens: 272_000, input_per_million_usd: 16, output_per_million_usd: 60, cache_read_per_million_usd: 0.8, cache_write_per_million_usd: 20 },
    },
  ],
  azure: [],
  google: [],
};

const DEFAULT_TIERS: Tiers = {
  fast: { provider: "anthropic", model_id: "claude-haiku-4-5-20251001" },
  // D-128: Opus 5.5 drafts at 40% of Fable 5.1's price; Fable stays in the picker for the hardest RFPs.
  reasoning: { provider: "anthropic", model_id: "claude-opus-5-5" },
};
export const DEFAULT_OPENAI_TIERS: Tiers = {
  fast: { provider: "openai", model_id: "gpt-6-luna" },
  reasoning: { provider: "openai", model_id: "gpt-6-sol" },
};
export const DEFAULT_PRICES: PriceTable = Object.fromEntries(
  Object.values(MODEL_CATALOG)
    .flat()
    .map(({ model_id, label: _label, ...price }) => [model_id, price]),
);

async function readSetting<T>(db: Db, key: string): Promise<T | undefined> {
  const row = await db.select().from(settings).where(eq(settings.key, key)).get();
  return row?.value as T | undefined;
}

async function writeSetting(db: Db, key: string, value: unknown): Promise<void> {
  putSetting(db, key, value, new Date().toISOString());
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

/**
 * Puts a change of model on the record: which tiers moved, from what to what, and who moved
 * them, so "who changed the model on Tuesday" has an answer. Nothing is written when nothing moved.
 */
export function recordTierChange(db: Db, from: Tiers, to: Tiers, actor_id: string): void {
  const moved = MODEL_TIER.filter((t) => from[t].provider !== to[t].provider || from[t].model_id !== to[t].model_id);
  if (!moved.length) return;
  recordEvent(db, {
    correlation_id: `settings-${crypto.randomUUID()}`,
    event_type: "settings.models_changed",
    actor_type: "user",
    actor_id,
    related_object_type: "setting",
    related_object_id: KEYS.tiers,
    metadata: { changes: Object.fromEntries(moved.map((t) => [t, { from: from[t], to: to[t] }])) },
  });
}

/** Stored prices with the catalog laid over them, so a model added to the catalog is priced on an existing db. */
export async function getPrices(db: Db = getDb()): Promise<PriceTable> {
  const existing = await readSetting<PriceTable>(db, KEYS.prices);
  if (!existing) await writeSetting(db, KEYS.prices, DEFAULT_PRICES);
  return { ...existing, ...DEFAULT_PRICES };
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
