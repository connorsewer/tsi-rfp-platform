import type { Db } from "@/lib/domain/db";
import { rawClient, toFtsQuery } from "@/lib/retrieve/fts";

/** Where FTS matched inside a snippet: the table marks these words, stemmed forms included (audit L-10). */
export const MARK_OPEN = "\u0002";
export const MARK_CLOSE = "\u0003";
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
  /** Holds some of the words, not all (audit L-10). */
  near?: boolean;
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
    hits = searchContent(db, { query, limit: opts.limit ?? SEARCH_LIMIT, snippets: false, mode: "library" }).map((h) => ({ id: h.content_item_id, rank: h.lexical_rank, ...(h.near ? { near: true } : {}) }));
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

/**
 * "Why it matched" for these items under this query. Items the query doesn't match get an empty
 * snippet. Audit L-10: the excerpt comes from the answer when the words are there, else from the
 * title; the matched words carry MARK_OPEN/MARK_CLOSE unless `marks` is false (the CSV).
 */
export function librarySnippets(db: Db, q: string, ids: string[], opts: { marks?: boolean } = {}): Record<string, string> {
  const match = toFtsQuery(q.trim(), { prefixLast: true });
  const out: Record<string, string> = {};
  if (!match || ids.length === 0) return out;
  const client = rawClient(db);
  const marks = opts.marks ?? true;
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = client
        .prepare(
          `SELECT content_item_id AS id,
             snippet(content_fts, 2, char(2), char(3), ' … ', 24) AS body,
             snippet(content_fts, 1, char(2), char(3), ' … ', 24) AS title
           FROM content_fts WHERE content_fts MATCH ? AND content_item_id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .all(match, ...chunk) as Array<{ id: string; body: string; title: string }>;
      for (const r of rows) {
        const picked = r.body.includes(MARK_OPEN) || !r.title.includes(MARK_OPEN) ? r.body : r.title;
        const text = snippetText(picked);
        out[r.id] = marks ? text : text.replace(/[\u0002\u0003]/g, "");
      }
    }
  } catch {
    // An unparseable query has no snippets.
  }
  for (const id of ids) out[id] ??= "";
  return out;
}
