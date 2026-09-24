import type { Db } from "@/lib/domain/db";
import { embedder } from "@/lib/ai-gateway/embed";
import type { MeaningSearch } from "./candidates";
import { embeddingCoverage, libraryMeaningSearch, refreshEmbeddings } from "./embeddings";

/**
 * D-081. The app's meaning search, and the refresh that keeps it current. The first search after
 * an import or an edit notices entries whose vector is missing or older than their text and starts
 * one background refresh (at most one at a time, and not again for five minutes). Searches go on
 * with the vectors that are current meanwhile. `EMBEDDINGS=off` turns both off.
 */

const REFRESH_EVERY_MS = 5 * 60_000;
let running: Promise<unknown> | null = null;
let lastStart = 0;

export function meaningOn(): boolean {
  return process.env.EMBEDDINGS !== "off" && !!process.env.OPENAI_API_KEY;
}

/** Starts a background refresh when entries are pending. Returns the running refresh, if any. */
export function maybeRefresh(db: Db): Promise<unknown> | null {
  if (!meaningOn() || process.env.VITEST) return null;
  if (running || Date.now() - lastStart < REFRESH_EVERY_MS) return running;
  const { entries, current } = embeddingCoverage(db);
  if (current >= entries) return null;
  lastStart = Date.now();
  running = refreshEmbeddings(db, embedder, { correlation_id: `embed-refresh-${lastStart}` })
    .then((r) => console.log(`[embeddings] ${r.embedded} entries embedded`))
    .catch((err) => console.error(`[embeddings] refresh stopped: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => {
      running = null;
    });
  return running;
}

export function appMeaningSearch(db: Db): MeaningSearch | undefined {
  if (!meaningOn()) return undefined;
  const search = libraryMeaningSearch(db, embedder);
  return async (question, filters, limit) => {
    maybeRefresh(db);
    return search(question, filters, limit);
  };
}
