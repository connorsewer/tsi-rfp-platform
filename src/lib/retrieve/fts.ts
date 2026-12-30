import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import { answerImageShas, readsOf, readText } from "@/lib/media/reads";

/**
 * FTS5 index over `content_items` (WO-retrieve item 7).
 *
 * `ensureFts(db)` runs when the database opens (`openDb`), not as a drizzle migration: hand-writing
 * `drizzle/meta/_journal.json` for a raw-SQL migration is fragile and drizzle-kit regenerates
 * it, while a `CREATE VIRTUAL TABLE IF NOT EXISTS` at open is idempotent and works the same for
 * `:memory:` test databases. The importer keeps the index in sync with explicit writes
 * (`indexContentItem`), so there are no triggers to keep in step with the Drizzle schema.
 *
 * Ranking: `bm25(content_fts, 10.0, 1.0, 3.0)` — title above tags above body.
 */

/** The connection under a database or a transaction on it (a transaction has no `$client`; its session holds the same connection). */
export function rawClient(db: Db): BetterSqlite3.Database {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return (d.$client ?? d.session?.client)!;
}

/** Lower is better (FTS5 bm25 returns negative scores). */
export const BM25 = "bm25(content_fts, 10.0, 1.0, 3.0)";

export function ensureFts(db: Db): void {
  rawClient(db).exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(
       content_item_id UNINDEXED, title, body, tags, tokenize='porter unicode61')`,
  );
}

export interface FtsRow {
  content_item_id: string;
  title: string;
  body: string;
  tags: string;
}

export function indexContentItem(db: Db, row: FtsRow): void {
  const client = rawClient(db);
  const metadata = (client.prepare(`SELECT metadata FROM content_items WHERE content_item_id = ?`).get(row.content_item_id) as { metadata: string } | undefined)?.metadata;
  client.prepare(`DELETE FROM content_fts WHERE content_item_id = ?`).run(row.content_item_id);
  client
    .prepare(`INSERT INTO content_fts (content_item_id, title, body, tags) VALUES (?, ?, ?, ?)`)
    .run(row.content_item_id, row.title, row.body, withPictureWords(db, row.tags, metadata));
}

/** D-234: an answer's tags with what the AI read in its pictures (each picture's description and printed words), so search finds an org chart by a name in it. */
function withPictureWords(db: Db, tags: string, metadata: unknown): string {
  const shas = answerImageShas(metadata);
  if (!shas.length) return tags;
  const read = readsOf(db, shas);
  return [tags, ...shas.map((sha) => readText(read.get(sha)))].filter(Boolean).join(" ");
}

/** Bulk index, one transaction. Used by the importer and after a schema reset. */
function indexContentItems(db: Db, rows: Iterable<FtsRow & { metadata?: unknown }>): number {
  const client = rawClient(db);
  const del = client.prepare(`DELETE FROM content_fts WHERE content_item_id = ?`);
  const ins = client.prepare(`INSERT INTO content_fts (content_item_id, title, body, tags) VALUES (?, ?, ?, ?)`);
  let n = 0;
  client.transaction(() => {
    for (const row of rows) {
      del.run(row.content_item_id);
      ins.run(row.content_item_id, row.title, row.body, row.metadata === undefined ? row.tags : withPictureWords(db, row.tags, row.metadata));
      n++;
    }
  })();
  return n;
}

/**
 * Rebuilds the whole index from `content_items`. `omitAlternates` leaves the importer's alternate
 * questions out of the tags column, so the retrieval test (retrieve/eval.ts) can ask them as
 * held-out questions on a copy of the database. The app never passes it.
 */
export function reindexAll(db: Db, opts: { omitAlternates?: boolean } = {}): number {
  const client = rawClient(db);
  ensureFts(db);
  client.exec(`DELETE FROM content_fts`);
  const rows = client
    .prepare(
      `SELECT content_item_id, title, content_text_or_reference AS body,
              line_of_business_tags, domain_tags, metadata FROM content_items`,
    )
    .all() as Array<{ content_item_id: string; title: string; body: string; line_of_business_tags: string; domain_tags: string; metadata: string }>;
  return indexContentItems(
    db,
    rows.map((r) => ({
      content_item_id: r.content_item_id,
      title: r.title,
      body: r.body,
      tags: tagText(metadataTagText(r.metadata, { source: true, derived: true, alternates: !opts.omitAlternates }), r.line_of_business_tags, r.domain_tags),
      metadata: r.metadata,
    })),
  );
}

/**
 * Tag words an item's metadata carries, for the FTS `tags` column. `source` covers what the
 * importer read (Responsive tags and alternate questions, library collections, KB keywords);
 * `derived` covers what later passes add (the tagging pass's summary, the phrasings of
 * duplicates folded into this item). A re-index that forgets these loses recall silently.
 */
export function metadataTagText(metadata: unknown, parts: { source?: boolean; derived?: boolean; alternates?: boolean } = { source: true, derived: true }): string {
  const m = (typeof metadata === "string" ? safeJson(metadata) : metadata) as Record<string, unknown> | null;
  if (!m || typeof m !== "object") return "";
  const str = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) ? v.filter((x) => typeof x === "string").join(" ") : "");
  const out: string[] = [];
  if (parts.source) out.push(str(m.tags), parts.alternates === false ? "" : str(m.alternate_questions), str(m.library_tags), str(m.collections), str(m.keywords));
  if (parts.derived) {
    const e = m.enrichment as { summary?: unknown } | undefined;
    const r = m.refine as { variant_questions?: unknown } | undefined;
    out.push(str(e?.summary), str(r?.variant_questions));
  }
  return out.filter(Boolean).join(" ");
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The `tags` FTS column: LOB and domain tags plus whatever tag text the origin carried. */
export function tagText(...parts: Array<string | string[] | null | undefined>): string {
  const out: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (Array.isArray(part)) out.push(...part);
    else if (part.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(part);
        if (Array.isArray(parsed)) out.push(...parsed.map(String));
      } catch {
        out.push(part);
      }
    } else out.push(part);
  }
  return out.join(" ").replace(/[;,]+/g, " ").replace(/\s+/g, " ").trim();
}

const MAX_TERMS = 40;

/** Words that match everything and rank nothing. Also used by the draft self-check's overlap figure. */
export const STOPWORDS = new Set(
  "the a an and or of to in for with on at by is are be as that this it its we our you your from not all any each per".split(" "),
);

export interface FtsQueryOptions {
  /**
   * The Library and the palette search as you type: the last word matches as a
   * prefix, so "custo" finds "customer". Input that ends in a space or punctuation doesn't.
   */
  prefixLast?: boolean;
}

/** The query's terms, each quoted: phrases first, then the words, the last as a prefix when asked. */
function ftsTerms(text: string, opts: FtsQueryOptions = {}): string[] {
  const phrases: string[] = [];
  const rest = text.replace(/"([^"]+)"/g, (_, phrase: string) => {
    const cleaned = phrase.replace(/["]/g, " ").trim();
    if (cleaned) phrases.push(`"${cleaned}"`);
    return " ";
  });
  const tokens = rest.toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    if (seen.size > MAX_TERMS) break;
  }
  // Still typing: the input ends in a word character, and that word is one of the terms.
  const typing = opts.prefixLast && /[a-z0-9]$/i.test(text) ? tokens.at(-1) : undefined;
  return [...phrases, ...[...seen].map((t) => (t === typing ? `"${t}"*` : `"${t}"`))];
}

/**
 * Text -> FTS5 MATCH expression. Quoted phrases in the input stay phrases;
 * stopwords outside them are dropped; every other token is quoted individually (so `RBAC/MFA`, `24x7` and stray
 * punctuation cannot break the query syntax) and the terms are OR'd for recall.
 */
export function toFtsQuery(text: string, opts: FtsQueryOptions = {}): string {
  return ftsTerms(text, opts).join(" OR ");
}

/** Every term, for ranking the entries that hold all of them first. Null for one term or none. */
export function allTermsQuery(text: string, opts: FtsQueryOptions = {}): string | null {
  const terms = ftsTerms(text, opts);
  return terms.length > 1 ? terms.join(" AND ") : null;
}
