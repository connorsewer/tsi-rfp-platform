import { recordBackgroundRun } from "@/lib/shell/background-health";
import { log } from "@/lib/log/logger";
import type { Db } from "@/lib/domain/db";
import { EMBEDDING, MAX_EMBED_CHARS, type Embedder } from "@/lib/ai-gateway/embedding-model";
import { plainText } from "@/lib/text/rich";
import { rawClient } from "./fts";
import { allowedIds } from "./search";
import type { CandidateFilters, MeaningSearch } from "./candidates";
import { PASSAGE_MIN, entryPassages, passageEmbeddingText } from "./passages";

/**
 * D-083. Meaning search over the library. Each entry gets one vector for its question and answer
 * (`content_embeddings`, owner_type "item"), made from the text drafting reads and tagged with that
 * text's hash and the model. A vector whose hash no longer matches its entry is never searched and
 * is redone by the next refresh, so an edit can't leave a stale meaning behind. The search is a
 * dot product over unit vectors in memory: about 3,200 x 512 floats, a few milliseconds, no index.
 * D-084: an entry longer than PASSAGE_MIN also gets a vector per passage (owner_type "passage",
 * owner_id "<entry>#<n>", tagged with the entry's hash), and an entry is as close as its closest vector.
 */

/** Refresh reads at most this many entries per run; the next run carries on. */
export const REFRESH_MAX = 5_000;
/** How long an in-memory copy of the vectors serves before it is read again. */
const INDEX_TTL_MS = 30_000;

/** The words a vector is made from: the question and the answer, as drafting reads them. */
export function embeddingText(title: string, body: string): string {
  return `${title}\n${plainText(body)}`.slice(0, MAX_EMBED_CHARS);
}

export function toBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export function fromBlob(b: Buffer): Float32Array {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

export function unit(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const s = n > 0 ? 1 / Math.sqrt(n) : 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * s;
  return out;
}

export interface EmbeddingCoverage {
  /** Entries with a body. */
  entries: number;
  /** Of those, with a vector made from their current text by the current model. */
  current: number;
}

// An entry is pending when its own vector, or (for a long entry) its first passage's, is missing or old.
const PENDING_SQL = `
  FROM content_items c
  LEFT JOIN content_embeddings e ON e.owner_type = 'item' AND e.owner_id = c.content_item_id AND e.model = ?
  LEFT JOIN content_embeddings p ON p.owner_type = 'passage' AND p.owner_id = c.content_item_id || '#0' AND p.model = ?
  WHERE length(trim(c.content_text_or_reference)) > 0
    AND (e.owner_id IS NULL OR e.content_hash <> c.content_hash OR e.dimensions <> ?
      OR (length(c.content_text_or_reference) > ${PASSAGE_MIN} AND (p.owner_id IS NULL OR p.content_hash <> c.content_hash OR p.dimensions <> ?)))`;
const pendingArgs = () => [EMBEDDING.model_id, EMBEDDING.model_id, EMBEDDING.dimensions, EMBEDDING.dimensions];

export function embeddingCoverage(db: Db): EmbeddingCoverage {
  const client = rawClient(db);
  const entries = (client.prepare(`SELECT count(*) AS n FROM content_items WHERE length(trim(content_text_or_reference)) > 0`).get() as { n: number }).n;
  const pending = (client.prepare(`SELECT count(*) AS n ${PENDING_SQL}`).get(...pendingArgs()) as { n: number }).n;
  return { entries, current: entries - pending };
}

export interface RefreshReport {
  embedded: number;
  pending_before: number;
  cost_note: string;
}

/** Embeds every entry whose vector is missing or made from older text. Resumable: it only reads what is pending. */
export async function refreshEmbeddings(db: Db, embed: Embedder, opts: { max?: number; correlation_id: string; onProgress?: (done: number, total: number) => void }): Promise<RefreshReport> {
  const client = rawClient(db);
  const rows = client
    .prepare(`SELECT c.content_item_id AS id, c.title, c.content_text_or_reference AS body, c.content_hash AS hash ${PENDING_SQL} LIMIT ?`)
    .all(...pendingArgs(), opts.max ?? REFRESH_MAX) as Array<{ id: string; title: string; body: string; hash: string }>;
  const upsert = client.prepare(
    `INSERT INTO content_embeddings (owner_type, owner_id, content_item_id, content_hash, model, dimensions, vector, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (owner_type, owner_id, model) DO UPDATE SET content_hash = excluded.content_hash, dimensions = excluded.dimensions, vector = excluded.vector, created_at = excluded.created_at`,
  );
  const dropPassages = client.prepare(`DELETE FROM content_embeddings WHERE owner_type = 'passage' AND content_item_id = ?`);
  // One text per entry, then one per passage of a long entry.
  const texts = rows.map((r) => {
    const plain = plainText(r.body);
    return [
      { owner_type: "item", owner_id: r.id, text: embeddingText(r.title, r.body) },
      ...entryPassages(plain).map((p) => ({ owner_type: "passage", owner_id: `${r.id}#${p.ordinal}`, text: passageEmbeddingText(r.title, p).slice(0, MAX_EMBED_CHARS) })),
    ];
  });
  let embedded = 0;
  const STEP = 192;
  let i = 0;
  while (i < rows.length) {
    // Whole entries per call, about STEP texts each.
    let j = i;
    let n = 0;
    while (j < rows.length && (j === i || n + texts[j].length <= STEP)) n += texts[j++].length;
    const chunk = rows.slice(i, j);
    const flat = texts.slice(i, j).flat();
    const vectors = await embed(flat.map((t) => t.text), { rfp_id: null, correlation_id: opts.correlation_id });
    const at = new Date().toISOString();
    client.transaction(() => {
      let k = 0;
      chunk.forEach((r, c) => {
        dropPassages.run(r.id);
        for (const t of texts[i + c]) upsert.run(t.owner_type, t.owner_id, r.id, r.hash, EMBEDDING.model_id, EMBEDDING.dimensions, toBlob(unit(vectors[k++])), at);
      });
    })();
    embedded += chunk.length;
    i = j;
    opts.onProgress?.(embedded, rows.length);
    invalidateIndex(db);
  }
  return { embedded, pending_before: rows.length, cost_note: `${rows.length} entries at ${EMBEDDING.model_id}` };
}

interface VectorIndex {
  at: number;
  /** One per vector: an entry with passages appears once per passage too. */
  ids: string[];
  /** Distinct entries. */
  entries: number;
  matrix: Float32Array;
  dims: number;
}

const indexes = new WeakMap<object, VectorIndex>();

function clientKey(db: Db): object {
  return rawClient(db);
}

export function invalidateIndex(db: Db): void {
  indexes.delete(clientKey(db));
}

/** Current vectors only: made by today's model from the entry's current text. */
function vectorIndex(db: Db): VectorIndex {
  const key = clientKey(db);
  const cached = indexes.get(key);
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached;
  const rows = rawClient(db)
    .prepare(
      `SELECT e.content_item_id AS id, e.vector FROM content_embeddings e
       JOIN content_items c ON c.content_item_id = e.content_item_id AND c.content_hash = e.content_hash
       WHERE e.model = ? AND e.dimensions = ?`,
    )
    .all(EMBEDDING.model_id, EMBEDDING.dimensions) as Array<{ id: string; vector: Buffer }>;
  const dims = EMBEDDING.dimensions;
  const matrix = new Float32Array(rows.length * dims);
  rows.forEach((r, i) => matrix.set(fromBlob(r.vector).subarray(0, dims), i * dims));
  const index = { at: Date.now(), ids: rows.map((r) => r.id), entries: new Set(rows.map((r) => r.id)).size, matrix, dims };
  indexes.set(key, index);
  return index;
}

/** Ids of the closest entries to a unit query vector, among `allowed`, best first. An entry scores its closest vector. */
export function nearest(db: Db, query: Float32Array, allowed: Set<string> | null, limit: number): Array<{ id: string; similarity: number }> {
  const { ids, matrix, dims } = vectorIndex(db);
  const best = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) {
    if (allowed && !allowed.has(ids[i])) continue;
    let s = 0;
    const off = i * dims;
    for (let d = 0; d < dims; d++) s += matrix[off + d] * query[d];
    if (s > (best.get(ids[i]) ?? -Infinity)) best.set(ids[i], s);
  }
  return [...best].map(([id, similarity]) => ({ id, similarity })).sort((a, b) => b.similarity - a.similarity).slice(0, limit);
}

/** The number of entries with a current vector in memory; zero means the meaning search is off. */
export function indexedCount(db: Db): number {
  return vectorIndex(db).entries;
}

const queryCache = new Map<string, Float32Array>();
const QUERY_CACHE_MAX = 500;

/**
 * The meaning search drafting, the library read and Search and ask use. With no vectors yet it
 * returns nothing and spends nothing. One embedding call per new question (about $0.000002).
 */
export function libraryMeaningSearch(db: Db, embed: Embedder): MeaningSearch {
  return async (question: string, filters: CandidateFilters, limit: number) => {
    if (indexedCount(db) === 0) return [];
    const key = question.trim();
    let q = queryCache.get(key);
    if (!q) {
      const [v] = await embed([key], { rfp_id: null, correlation_id: "meaning-search" });
      q = unit(v);
      if (queryCache.size >= QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value as string);
      queryCache.set(key, q);
    }
    const hasFilter = !!(filters.lob?.length || filters.excludeLob?.length || filters.domains?.length || filters.trust?.length || filters.usableOnly);
    return nearest(db, q, hasFilter ? allowedIds(db, filters) : null, limit).map((n) => n.id);
  };
}

const REFRESH_EVERY_MS = 5 * 60_000;
let running: Promise<unknown> | null = null;
let lastStart = 0;

/** Meaning search runs unless `EMBEDDINGS=off`. */
export function meaningOn(): boolean {
  return process.env.EMBEDDINGS !== "off";
}

/**
 * Starts one background refresh when entries are pending: at most one at a time, and not again for
 * five minutes. Searches go on with the vectors that are current meanwhile. Returns the running one.
 */
export function maybeRefresh(db: Db, embed: Embedder): Promise<unknown> | null {
  if (!meaningOn() || process.env.VITEST) return null;
  if (running || Date.now() - lastStart < REFRESH_EVERY_MS) return running;
  const { entries, current } = embeddingCoverage(db);
  if (current >= entries) return null;
  lastStart = Date.now();
  running = refreshEmbeddings(db, embed, { correlation_id: `embed-refresh-${lastStart}` })
    .then((r) => {
      log.info("embeddings", "refreshed", { embedded: r.embedded });
      recordBackgroundRun(db, "embeddings", true);
    })
    .catch((err) => {
      log.error("embeddings", "refresh stopped", { err });
      recordBackgroundRun(db, "embeddings", false, err);
    })
    .finally(() => {
      running = null;
    });
  return running;
}

/** The app's meaning search: the first search after an import or edit also starts the refresh. */
export function appMeaningSearch(db: Db, embed: Embedder): MeaningSearch | undefined {
  if (!meaningOn()) return undefined;
  const search = libraryMeaningSearch(db, embed);
  return async (question, filters, limit) => {
    maybeRefresh(db, embed);
    return search(question, filters, limit);
  };
}
