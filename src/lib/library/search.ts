import type { Db } from "@/lib/domain/db";
import { rawClient, toFtsQuery } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { snippetText } from "@/lib/text/rich";

/**
 * Audit L-09: the Library's search returns every match, so facet counts, filters and the CSV cover
 * the whole result, not the top 200. The cap only guards against a runaway query; the table says
 * "top N" if it is ever reached.
 */
export const SEARCH_LIMIT = 10_000;

/** Snippets are built for the rows on screen, this many at a time; the rest arrive as the list scrolls. */
export const SNIPPET_BATCH = 200;

export interface LibraryHit {
  id: string;
  /** 1-based, bm25 blended with usage (searchContent). */
  rank: number;
  /** "Why it matched": the FTS snippet around the matched words. Sent for the first rows only. */
  snippet?: string;
}

export interface LibrarySearch {
  q: string;
  hits: LibraryHit[];
  limit: number;
}

/** FTS5 over the library for the Library page's search box, best match first. An unparseable query matches nothing. */
export function searchLibrary(db: Db, q: string, opts: { limit?: number; snippets?: number } = {}): LibraryHit[] {
  const query = q.trim();
  if (!query) return [];
  let hits: LibraryHit[];
  try {
    hits = searchContent(db, { query, limit: opts.limit ?? SEARCH_LIMIT, snippets: false }).map((h) => ({ id: h.content_item_id, rank: h.lexical_rank }));
  } catch {
    return [];
  }
  const first = opts.snippets ?? SNIPPET_BATCH;
  if (first > 0) {
    const found = librarySnippets(db, query, hits.slice(0, first).map((h) => h.id));
    for (const h of hits.slice(0, first)) h.snippet = found[h.id] ?? "";
  }
  return hits;
}

/** The search box's payload: every match, with snippets for the first batch. */
export function librarySearch(db: Db, q: string): LibrarySearch {
  return { q, hits: searchLibrary(db, q), limit: SEARCH_LIMIT };
}

/** "Why it matched" for these items under this query. Items the query doesn't match get an empty snippet. */
export function librarySnippets(db: Db, q: string, ids: string[]): Record<string, string> {
  const match = toFtsQuery(q.trim());
  const out: Record<string, string> = {};
  if (!match || ids.length === 0) return out;
  const client = rawClient(db);
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = client
        .prepare(
          `SELECT content_item_id AS id, snippet(content_fts, 2, '', '', ' … ', 24) AS snippet
           FROM content_fts WHERE content_fts MATCH ? AND content_item_id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .all(match, ...chunk) as Array<{ id: string; snippet: string }>;
      for (const r of rows) out[r.id] = snippetText(r.snippet);
    }
  } catch {
    // An unparseable query has no snippets.
  }
  for (const id of ids) out[id] ??= "";
  return out;
}
