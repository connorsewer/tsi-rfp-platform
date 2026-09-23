import type { Db } from "@/lib/domain/db";
import { searchContent } from "@/lib/retrieve/search";

/** How many FTS matches the Library shows. The table says "Top 200 matches" when a query hits the cap. */
export const SEARCH_LIMIT = 200;

export interface LibraryHit {
  id: string;
  /** 1-based, bm25 blended with usage (searchContent). */
  rank: number;
  /** "Why it matched": the FTS snippet around the matched words. */
  snippet: string;
}

/** FTS5 over the library for the Library page's search box. An unparseable query matches nothing. */
export function searchLibrary(db: Db, q: string, limit = SEARCH_LIMIT): LibraryHit[] {
  const query = q.trim();
  if (!query) return [];
  try {
    return searchContent(db, { query, limit }).map((h) => ({ id: h.content_item_id, rank: h.lexical_rank, snippet: h.snippet }));
  } catch {
    return [];
  }
}
