import type { Db } from "@/lib/domain/db";
import type { LineOfBusiness, TRUST_STATUS } from "@/lib/domain/enums";
import { outcomePrior, outcomeSignals, type OutcomeSignal } from "@/lib/outcomes/signals";
import { BM25, allTermsQuery, ensureFts, rawClient, toFtsQuery } from "./fts";
import { snippetText } from "@/lib/text/rich";
import { oneClientSql } from "@/lib/library/one-client-read";
import { sentSinceCached, type SentSince } from "@/lib/library/used";
import { DAY_MS } from "@/lib/time/day";

/**
 * Lexical search over `content_items` (WO-retrieve item 8). Plan §5: FTS5,
 * lexical first, filtered by LOB and tags. LOB / domain / trust filters run
 * first as a subquery on `content_items`, then bm25 blended with a usage prior
 * ranks what is left (usage count is the gold signal; A15: as a pure
 * tie-break it never fired).
 */

/**
 * bm25 here runs roughly -5 to -20 and the top ten of a query sit within 1 to 3 points,
 * so ln(usage + 1) at this weight lifts an answer used 295 times by about 1.4: enough to
 * pass a marginally better match, not a clearly better one.
 */
export const USAGE_PRIOR_WEIGHT = 0.25;

/**
 * Post-mortem nudge (outcomes/outcomePrior, clamped to plus or minus 3): each win or "reuse"
 * mark on an answer that cited the item lifts it half a bm25 point, each "rework" mark
 * lowers it as much. Enough to reorder near-ties, never to bury a clearly better match.
 */
export const OUTCOME_PRIOR_WEIGHT = 0.5;

/**
 * Standing (D-027): a person's approval lifts an item one bm25 point (half for approved with
 * conditions), and use in the last 18 months lifts it half a point, so between two close
 * matches the vetted, recently used answer wins. D-039: an answer on the "used 3x or more since
 * 2025-07-01" list lifts another half point. An answer the tagging pass read as written for
 * one client drops half a point. Same scale as the usage prior: it reorders
 * near-ties, never a clearly better match.
 */
const STANDING_WEIGHT = 1;
const RECENT_USE_MONTHS = 18;

/** Statuses drafting never reads (D-027): a person said no, or the item was replaced or expired. */
/** Reference only is "readable for background, never pasted into an answer" (trust-decision.ts), so drafting leaves it out too. */
export const UNUSABLE_TRUST = ["rejected", "archived", "superseded", "stale", "reference_only"] as const;

/** Refine flags (retrieve/refine.ts) that leave nothing to draft from. */
export const UNUSABLE_QUALITY = ["empty", "pointer_only"] as const;

export type TrustStatus = (typeof TRUST_STATUS)[number];

export interface SearchHit {
  content_item_id: string;
  title: string;
  content_hash: string;
  trust_status: string;
  usage_count: number | null;
  origin: string;
  line_of_business_tags: string[];
  domain_tags: string[];
  /** 1-based position in lexical order. */
  lexical_rank: number;
  /** bm25 score (negative, lower is a better match). Reranking overwrites this. */
  score: number | null;
  snippet: string;
  /** Library mode: holds some of the query's words, not all. */
  near?: boolean;
}

export interface SearchOptions {
  query: string;
  lob?: LineOfBusiness[];
  /** Entries carrying any of these tags are left out: another TSI company's own material (rfp/entity.ts). */
  excludeLob?: LineOfBusiness[];
  /**
   * D-202, a DebtNext or VetVantage bid: an entry that `lob` takes in only through its Other tag
   * counts only when a company read finds it neutral at its current words (library/company-scope.ts).
   */
  sharedIfNeutral?: boolean;
  domains?: string[];
  trust?: TrustStatus[];
  /**
   * Drafting's view (D-027): leave out unusable statuses, duplicates folded into another item,
   * and answers that are empty or only point elsewhere. The library's own search shows all.
   */
  usableOnly?: boolean;
  limit?: number;
  /** False skips building snippets (the Library asks for them only for the rows it shows). */
  snippets?: boolean;
  now?: Date;
  /**
   * `library` (the Library and the palette): the last word matches as a prefix while
   * it's typed, and entries holding every word rank above those holding some, which are marked
   * `near`. `retrieve` (default, drafting): any word, for recall.
   */
  mode?: "retrieve" | "library";
  /** Outcome signals already read for this request, so a caller searching many times reads them once. */
  signals?: Map<string, OutcomeSignal>;
  /** D-256: bids each entry went out in since Responsive stopped counting (library/used.ts). */
  sent?: Map<string, SentSince>;
}

interface Row {
  content_item_id: string;
  title: string;
  content_hash: string;
  trust_status: string;
  usage_count: number | null;
  last_used_at: string | null;
  origin: string;
  line_of_business_tags: string | null;
  domain_tags: string | null;
  bm25: number;
  standing: number;
  snippet: string;
}

function jsonArray(text: string | null): string[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/** What narrows a search to the entries drafting may use. */
export type SearchFilters = Pick<SearchOptions, "lob" | "excludeLob" | "sharedIfNeutral" | "domains" | "trust" | "usableOnly">;

/**
 * The WHERE clauses for a search's filters, over `content_items` aliased `c`. Shared with the
 * meaning search (D-083), so both find only what drafting may use.
 */
export function filterClauses(opts: SearchFilters): { where: string[]; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.lob?.length && opts.sharedIfNeutral && opts.lob.includes("OTHER")) {
    const own = opts.lob.filter((l) => l !== "OTHER");
    const neutral = `(EXISTS (SELECT 1 FROM json_each(c.line_of_business_tags) WHERE value = 'OTHER') AND EXISTS (SELECT 1 FROM library_company_reads r WHERE r.content_item_id = c.content_item_id AND r.content_hash = c.content_hash AND r.neutral = 1))`;
    where.push(own.length ? `(EXISTS (SELECT 1 FROM json_each(c.line_of_business_tags) WHERE value IN (${placeholders(own.length)})) OR ${neutral})` : neutral);
    params.push(...own);
  } else if (opts.lob?.length) {
    where.push(`EXISTS (SELECT 1 FROM json_each(c.line_of_business_tags) WHERE value IN (${placeholders(opts.lob.length)}))`);
    params.push(...opts.lob);
  }
  if (opts.excludeLob?.length) {
    where.push(`NOT EXISTS (SELECT 1 FROM json_each(c.line_of_business_tags) WHERE value IN (${placeholders(opts.excludeLob.length)}))`);
    params.push(...opts.excludeLob);
  }
  if (opts.domains?.length) {
    where.push(`EXISTS (SELECT 1 FROM json_each(c.domain_tags) WHERE value IN (${placeholders(opts.domains.length)}))`);
    params.push(...opts.domains);
  }
  if (opts.trust?.length) {
    where.push(`c.trust_status IN (${placeholders(opts.trust.length)})`);
    params.push(...opts.trust);
  }
  if (opts.usableOnly) {
    where.push(`c.trust_status NOT IN (${placeholders(UNUSABLE_TRUST.length)})`);
    params.push(...UNUSABLE_TRUST);
    where.push(`json_extract(c.metadata, '$.refine.duplicate_of') IS NULL`);
    // An expert said TSI can't support it, and its owner hasn't decided yet (library/expert-verdicts.ts).
    where.push(`json_extract(c.metadata, '$.expert_hold') IS NULL`);
    where.push(`NOT EXISTS (SELECT 1 FROM json_each(c.metadata, '$.refine.quality') WHERE value IN (${placeholders(UNUSABLE_QUALITY.length)}))`);
    params.push(...UNUSABLE_QUALITY);
  }
  return { where, params };
}

export function allowedIds(db: Db, opts: SearchFilters): Set<string> {
  const { where, params } = filterClauses(opts);
  const rows = rawClient(db)
    .prepare(`SELECT c.content_item_id AS id FROM content_items c ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`)
    .all(...params) as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

/**
 * D-256: Used is Responsive's count plus each bid sent since, so a bid sent lifts the usage prior,
 * and one in the last 18 months earns the recent-use standing the SQL gave only to Responsive's date.
 */
function withSent(r: Row, sent: SentSince | undefined, recentSince: string): Row {
  if (!sent) return r;
  const recentBefore = (r.last_used_at ?? "").slice(0, 10) >= recentSince;
  return { ...r, usage_count: (r.usage_count ?? 0) + sent.bids, standing: r.standing + (!recentBefore && sent.last >= recentSince ? 0.5 : 0) };
}

export function searchContent(db: Db, opts: SearchOptions): SearchHit[] {
  ensureFts(db);
  const library = opts.mode === "library";
  const match = toFtsQuery(opts.query, { prefixLast: library });
  if (!match) return [];

  const { where, params } = filterClauses(opts);
  // The filters read the joined row, so only matching entries are checked (was a scan of the whole library per search).
  const filter = where.length ? `AND ${where.join(" AND ")}` : "";

  const recentSince = new Date((opts.now ?? new Date()).getTime() - RECENT_USE_MONTHS * 30.44 * DAY_MS).toISOString().slice(0, 10);
  const standing = `(CASE c.trust_status WHEN 'approved_trusted' THEN 1.0 WHEN 'approved_with_conditions' THEN 0.5 ELSE 0 END
      + CASE WHEN substr(COALESCE(c.last_used_at, ''), 1, 10) >= ? THEN 0.5 ELSE 0 END
      + CASE WHEN json_extract(c.metadata, '$.heavy_use') IS NOT NULL THEN 0.5 ELSE 0 END
      - CASE WHEN ${oneClientSql("c")} THEN 0.5 ELSE 0 END)`;
  const sql = `
    SELECT c.content_item_id, c.title, c.content_hash, c.trust_status, c.usage_count, c.last_used_at, c.origin,
           c.line_of_business_tags, c.domain_tags,
           ${BM25} AS bm25,
           ${standing} AS standing,
           ${opts.snippets === false ? "''" : "snippet(content_fts, 2, '', '', ' … ', 24)"} AS snippet
    FROM content_fts f
    JOIN content_items c ON c.content_item_id = f.content_item_id
    WHERE content_fts MATCH ? ${filter}
    ORDER BY bm25 - ${USAGE_PRIOR_WEIGHT} * ln(COALESCE(c.usage_count, 0) + 1) - ${STANDING_WEIGHT} * standing ASC, COALESCE(c.usage_count, 0) DESC
    LIMIT ?`;

  const limit = opts.limit ?? 20;
  // Library mode reorders by "every word" after the fetch, so a short list reads deeper first.
  const keep = library ? Math.max(limit * 5, 100) : limit;
  const signals = opts.signals ?? outcomeSignals(db);
  const sent = opts.sent ?? sentSinceCached(db);
  // With outcomes or bids sent since Responsive on record, over-fetch and re-blend so a nudged item from just past the cut can surface.
  const reblend = signals.size > 0 || sent.size > 0;
  let rows = (rawClient(db).prepare(sql).all(recentSince, match, ...params, reblend ? keep * 3 : keep) as Row[]).map((r) => withSent(r, sent.get(r.content_item_id), recentSince));
  if (reblend) {
    const blend = (r: Row) =>
      r.bm25 - USAGE_PRIOR_WEIGHT * Math.log((r.usage_count ?? 0) + 1) - STANDING_WEIGHT * r.standing - OUTCOME_PRIOR_WEIGHT * outcomePrior(signals.get(r.content_item_id));
    rows = rows
      .map((r, i) => ({ r, i, key: blend(r) }))
      .sort((a, b) => a.key - b.key || (b.r.usage_count ?? 0) - (a.r.usage_count ?? 0) || a.i - b.i)
      .slice(0, keep)
      .map((x) => x.r);
  }

  // Library mode: every word first, in their own order, then the rest.
  let near: Set<string> | null = null;
  const every = library ? allTermsQuery(opts.query, { prefixLast: true }) : null;
  if (every && rows.length) {
    const all = new Set((rawClient(db).prepare(`SELECT content_item_id AS id FROM content_fts WHERE content_fts MATCH ?`).all(every) as Array<{ id: string }>).map((r) => r.id));
    near = new Set(rows.filter((r) => !all.has(r.content_item_id)).map((r) => r.content_item_id));
    rows = [...rows.filter((r) => all.has(r.content_item_id)), ...rows.filter((r) => !all.has(r.content_item_id))];
  }
  rows = rows.slice(0, limit);

  return rows.map((r, i) => ({
    content_item_id: r.content_item_id,
    title: r.title,
    content_hash: r.content_hash,
    trust_status: r.trust_status,
    usage_count: r.usage_count,
    origin: r.origin,
    line_of_business_tags: jsonArray(r.line_of_business_tags),
    domain_tags: jsonArray(r.domain_tags),
    lexical_rank: i + 1,
    score: r.bm25,
    snippet: snippetText(r.snippet),
    ...(near ? { near: near.has(r.content_item_id) } : {}),
  }));
}

/** Full text of a hit, for reranking and snapshot loading. */
export function contentBody(db: Db, content_item_id: string): string {
  const row = rawClient(db)
    .prepare(`SELECT content_text_or_reference AS body FROM content_items WHERE content_item_id = ?`)
    .get(content_item_id) as { body: string } | undefined;
  return row?.body ?? "";
}
