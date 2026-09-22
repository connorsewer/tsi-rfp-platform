import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";

/**
 * FTS5 index over `content_items` (WO-retrieve item 7).
 *
 * Chosen approach: **`ensureFts(db)` at first use**, not a drizzle migration.
 * Hand-writing `drizzle/meta/_journal.json` for a raw-SQL migration is fragile
 * and drizzle-kit regenerates it; a `CREATE VIRTUAL TABLE IF NOT EXISTS` at
 * open is idempotent and works the same for `:memory:` test databases. The
 * index is kept in sync by explicit writes from the importer (`indexContentItem`),
 * so there are no triggers to keep in step with the Drizzle schema.
 *
 * Ranking: `bm25(content_fts, 10.0, 1.0, 3.0)` — title above tags above body.
 */

export function rawClient(db: Db): BetterSqlite3.Database {
  return (db as unknown as { $client: BetterSqlite3.Database }).$client;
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

/** Replaces one item's index row. */
export function indexContentItem(db: Db, row: FtsRow): void {
  const client = rawClient(db);
  client.prepare(`DELETE FROM content_fts WHERE content_item_id = ?`).run(row.content_item_id);
  client
    .prepare(`INSERT INTO content_fts (content_item_id, title, body, tags) VALUES (?, ?, ?, ?)`)
    .run(row.content_item_id, row.title, row.body, row.tags);
}

/** Bulk index, one transaction. Used by the importer and after a schema reset. */
export function indexContentItems(db: Db, rows: Iterable<FtsRow>): number {
  const client = rawClient(db);
  const del = client.prepare(`DELETE FROM content_fts WHERE content_item_id = ?`);
  const ins = client.prepare(`INSERT INTO content_fts (content_item_id, title, body, tags) VALUES (?, ?, ?, ?)`);
  let n = 0;
  client.transaction(() => {
    for (const row of rows) {
      del.run(row.content_item_id);
      ins.run(row.content_item_id, row.title, row.body, row.tags);
      n++;
    }
  })();
  return n;
}

/** Rebuilds the whole index from `content_items`. */
export function reindexAll(db: Db): number {
  const client = rawClient(db);
  ensureFts(db);
  client.exec(`DELETE FROM content_fts`);
  const rows = client
    .prepare(
      `SELECT content_item_id, title, content_text_or_reference AS body,
              line_of_business_tags, domain_tags FROM content_items`,
    )
    .all() as Array<{ content_item_id: string; title: string; body: string; line_of_business_tags: string; domain_tags: string }>;
  return indexContentItems(
    db,
    rows.map((r) => ({
      content_item_id: r.content_item_id,
      title: r.title,
      body: r.body,
      tags: tagText(r.line_of_business_tags, r.domain_tags),
    })),
  );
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

/**
 * Text -> FTS5 MATCH expression. Quoted phrases in the input stay phrases;
 * stopwords outside them are dropped; every other token is quoted individually (so `RBAC/MFA`, `24x7` and stray
 * punctuation cannot break the query syntax) and the terms are OR'd for recall.
 */
export function toFtsQuery(text: string): string {
  const phrases: string[] = [];
  const rest = text.replace(/"([^"]+)"/g, (_, phrase: string) => {
    const cleaned = phrase.replace(/["]/g, " ").trim();
    if (cleaned) phrases.push(`"${cleaned}"`);
    return " ";
  });
  const seen = new Set<string>();
  for (const token of rest.toLowerCase().split(/[^a-z0-9]+/i)) {
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    if (seen.size > MAX_TERMS) break;
  }
  const terms = [...phrases, ...[...seen].map((t) => `"${t}"`)];
  return terms.join(" OR ");
}
