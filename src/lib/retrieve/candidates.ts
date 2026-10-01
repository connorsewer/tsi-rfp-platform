import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { OutcomeSignal } from "@/lib/outcomes/signals";
import { outcomeSignals } from "@/lib/outcomes/signals";
import { expandQuery, expansionText } from "./expand";
import { appMeaningSearch } from "./embeddings";
import { searchContent, type SearchHit, type SearchOptions } from "./search";
import { rawClient } from "./fts";
import { rareSearch } from "./rare";

/**
 * D-080. The candidates Jev reads, pooled from more than one way of finding them. The word search
 * finds entries that share the buyer's words; the expanded search finds entries that use other
 * words for the same thing (expand.ts); the meaning search (D-083, embeddings.ts) finds entries close in meaning.
 * Each finds its own top 20 and the pool is their union, so a list that finds nothing new costs
 * nothing. The pool's order only matters when Jev can't read: then it is a rank fusion with the
 * buyer's own words first on ties.
 */

/** Each way of finding reads this deep. */
export const ARM_DEPTH = 20;
/** Jev reads at most this many (was 20 before D-080). */
export const POOL_SIZE = 30;
/** Places a one-client entry drops in the meaning list, the meaning search's share of the standing prior's one-client penalty. */
export const ONE_CLIENT_DEMOTION = 5;
/** Reciprocal rank fusion constant (Cormack et al. 2009). Only orders the pool when Jev can't read. */
const RRF_K = 60;

export type CandidateArm = "words" | "expanded" | "meaning" | "rare";

export interface PoolHit extends SearchHit {
  /** Which ways of finding returned it, with its 1-based place in each. */
  found_by: Partial<Record<CandidateArm, number>>;
}

export type CandidateFilters = Pick<SearchOptions, "lob" | "domains" | "trust" | "usableOnly">;

/** A meaning search: the ids of the closest usable entries, best first. Supplied by embeddings.ts once it exists. */
export type MeaningSearch = (question: string, filters: CandidateFilters, limit: number) => Promise<string[]>;

export interface PoolInput {
  question: string;
  filters: CandidateFilters;
  /** Other words for the question (expand.ts). Empty skips the expanded search. */
  expansion?: string[];
  /** Ids from the meaning search, best first. */
  meaning?: string[];
  depth?: number;
  pool?: number;
  signals?: Map<string, OutcomeSignal>;
  /** D-153: also pool the exact-phrase search for the question's rare terms (rare.ts). Defaults to RARE_TERMS=on. */
  rare?: boolean;
}

/** D-153: the rare-term search joins the pool only when asked, until the retrieval test says it helps. */
export const rareTermsOn = () => process.env.RARE_TERMS === "on";

/** Pure pooling over already-found lists; the unit tests and the retrieval test call this directly. */
export function poolCandidates(db: Db, input: PoolInput): PoolHit[] {
  const depth = input.depth ?? ARM_DEPTH;
  const pool = input.pool ?? POOL_SIZE;
  const signals = input.signals ?? outcomeSignals(db);
  const base = { ...input.filters, limit: depth, signals };
  const words = searchContent(db, { ...base, query: input.question });
  const extra = input.expansion?.length ? expansionText(input.expansion) : "";
  // The other words go first: the word search keeps at most 40 terms, and a long requirement would crowd them out.
  const expanded = extra ? searchContent(db, { ...base, query: `${extra} ${input.question}` }) : [];

  const hasExpansion = expanded.length > 0;
  const byId = new Map<string, PoolHit>();
  const score = new Map<string, number>();
  const add = (arm: CandidateArm, ids: string[], hit: (id: string) => SearchHit | undefined) => {
    ids.forEach((id, i) => {
      const h = byId.get(id) ?? (() => {
        const found = hit(id);
        if (!found) return undefined;
        const created: PoolHit = { ...found, found_by: {} };
        byId.set(id, created);
        return created;
      })();
      if (!h) return;
      h.found_by[arm] = i + 1;
      // The expanded search (the buyer's words plus the other words) and the meaning search order the
      // pool; the buyer's words alone only add what both missed, at the end. On made-up data (D-080)
      // the words alone found the answer in the top 5 for 70% of questions, the expanded search 92%.
      const leads = arm !== "words" || !hasExpansion;
      if (leads) score.set(id, (score.get(id) ?? 0) + (arm === "meaning" ? 0.999 : 1) / (RRF_K + i + 1));
      else if (!score.has(id)) score.set(id, -1 + 1 / (RRF_K + i + 1));
    });
  };
  const hitIn = (list: SearchHit[]) => (id: string) => list.find((h) => h.content_item_id === id);
  // Leading lists first, so the buyer's words alone only fill in behind them.
  add("expanded", expanded.map((h) => h.content_item_id), hitIn(expanded));
  if (input.meaning?.length) {
    // Audit R4: the meaning search orders by closeness alone, so a one-client entry takes the same
    // one-client demotion the word searches give it (search.ts standing prior) before it is pooled.
    const oneClient = oneClientIds(db, input.meaning.slice(0, depth));
    const meaningIds = input.meaning
      .slice(0, depth)
      .map((id, i) => ({ id, key: i + (oneClient.has(id) ? ONE_CLIENT_DEMOTION : 0) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.id);
    const known = new Map([...words, ...expanded].map((h) => [h.content_item_id, h] as const));
    const missing = meaningIds.filter((id) => !known.has(id));
    const rows = missing.length ? meaningRows(db, missing) : new Map<string, SearchHit>();
    add("meaning", meaningIds, (id) => known.get(id) ?? rows.get(id));
  }
  if (input.rare ?? rareTermsOn()) {
    const rareIds = rareSearch(db, input.question, input.filters, depth);
    const known = new Map([...byId.values()].map((h) => [h.content_item_id, h as SearchHit] as const));
    for (const h of [...words, ...expanded]) if (!known.has(h.content_item_id)) known.set(h.content_item_id, h);
    const missing = rareIds.filter((id) => !known.has(id));
    const rows = missing.length ? meaningRows(db, missing) : new Map<string, SearchHit>();
    add("rare", rareIds, (id) => known.get(id) ?? rows.get(id));
  }
  add("words", words.map((h) => h.content_item_id), hitIn(words));
  return [...byId.values()]
    .sort((a, b) => (score.get(b.content_item_id) ?? 0) - (score.get(a.content_item_id) ?? 0))
    .slice(0, pool)
    .map((h, i) => ({ ...h, lexical_rank: i + 1 }));
}

export interface FindInput {
  question: string;
  filters: CandidateFilters;
  rfp_id: string | null;
  correlation_id: string;
  depth?: number;
  pool?: number;
  signals?: Map<string, OutcomeSignal>;
  /** False skips the expansion call (the library's type-ahead never expands). */
  expand?: boolean;
  /** D-153: pool the rare-term search too (defaults to RARE_TERMS=on). */
  rare?: boolean;
}

export interface FindDeps {
  gateway?: Partial<Pick<AiGateway, "generate" | "embed">>;
  meaning?: MeaningSearch;
}

/**
 * Expands (cached), searches by meaning when vectors exist, and pools. Never throws for a missing AI
 * piece. With a gateway that embeds and no meaning search given, the app's own is used (D-083).
 */
export async function findCandidates(db: Db, deps: FindDeps, input: FindInput): Promise<PoolHit[]> {
  const depth = input.depth ?? ARM_DEPTH;
  const meaningSearch = deps.meaning ?? (deps.gateway?.embed ? appMeaningSearch(db, deps.gateway.embed) : undefined);
  const [expansion, meaning] = await Promise.all([
    input.expand === false ? Promise.resolve([] as string[]) : expandQuery(db, deps.gateway, input.question, { rfp_id: input.rfp_id, correlation_id: input.correlation_id }),
    meaningSearch ? meaningSearch(input.question, input.filters, depth).catch(() => [] as string[]) : Promise.resolve([] as string[]),
  ]);
  return poolCandidates(db, { question: input.question, filters: input.filters, expansion, meaning, depth, pool: input.pool, signals: input.signals, rare: input.rare });
}

/** Of these ids, the entries the tagging pass marked as about one client, on their current text (as search.ts reads it). */
/** Entries the tagging pass marked as written for one client, on their current text. */
export function oneClientIds(db: Db, ids: string[]): Set<string> {
  if (!ids.length) return new Set();
  const client = rawClient(db);
  const rows = client
    .prepare(
      `SELECT content_item_id FROM content_items
       WHERE content_item_id IN (${ids.map(() => "?").join(", ")})
         AND json_extract(metadata, '$.enrichment.client_specific') = 1
         AND json_extract(metadata, '$.enrichment.content_hash') = content_hash`,
    )
    .all(...ids) as Array<{ content_item_id: string }>;
  return new Set(rows.map((r) => r.content_item_id));
}

/** SearchHit fields for entries only the meaning search found. */
function meaningRows(db: Db, ids: string[]): Map<string, SearchHit> {
  const client = rawClient(db);
  const rows = client
    .prepare(
      `SELECT content_item_id, title, content_hash, trust_status, usage_count, origin, line_of_business_tags, domain_tags,
              substr(content_text_or_reference, 1, 200) AS snippet
       FROM content_items WHERE content_item_id IN (${ids.map(() => "?").join(", ")})`,
    )
    .all(...ids) as Array<Record<string, unknown>>;
  const arr = (v: unknown) => {
    try {
      const p: unknown = JSON.parse(String(v ?? "[]"));
      return Array.isArray(p) ? p.map(String) : [];
    } catch {
      return [];
    }
  };
  return new Map(
    rows.map((r) => [
      String(r.content_item_id),
      {
        content_item_id: String(r.content_item_id),
        title: String(r.title),
        content_hash: String(r.content_hash),
        trust_status: String(r.trust_status),
        usage_count: (r.usage_count as number | null) ?? null,
        origin: String(r.origin),
        line_of_business_tags: arr(r.line_of_business_tags),
        domain_tags: arr(r.domain_tags),
        lexical_rank: 0,
        score: null,
        snippet: String(r.snippet ?? ""),
      },
    ]),
  );
}
