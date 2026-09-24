import type { Db } from "@/lib/domain/db";
import { textHash } from "@/lib/library/facts-check";
import { embeddingCoverage } from "./embeddings";
import { ensureFts, rawClient } from "./fts";
import { metadataOnContract } from "./metadata-contract";

/**
 * Audit R2. The library health check: the derived copies retrieval reads (word index, meaning
 * vectors, facts checks, fact links) against the entries they were made from. Nothing here fixes
 * anything; each count names what would. Runs after every import and on Settings. Model-free.
 */
export interface LibraryHealth {
  entries: number;
  /** Entries with text that the word search can't find (fix: reindex). */
  word_index_missing: number;
  /** Word-index rows for entries that no longer exist (fix: reindex). */
  word_index_orphans: number;
  /** Entries whose meaning vector is missing or made from older text (fix: the background refresh). */
  vectors_waiting: number;
  /** Vectors for deleted entries, and passage vectors left from older text (fix: the refresh drops them). */
  vectors_orphaned: number;
  /** Facts checks read from text that has since changed (fix: run the facts check). */
  facts_checks_stale: number;
  /** Fact links for changed text, deleted entries or facts no longer in the registry (fix: run the facts check). */
  fact_links_stale: number;
  /** Entries whose retrieval metadata breaks the written contract (metadata-contract.ts). */
  metadata_off_contract: number;
}

export function libraryHealth(db: Db): LibraryHealth {
  ensureFts(db);
  const client = rawClient(db);
  const count = (sql: string) => (client.prepare(sql).get() as { n: number }).n;
  const meaning = embeddingCoverage(db);

  let facts_checks_stale = 0;
  let metadata_off_contract = 0;
  for (const r of client.prepare(`SELECT coalesce(content_text_or_reference, '') AS body, coalesce(metadata, '{}') AS meta FROM content_items`).iterate() as Iterable<{ body: string; meta: string }>) {
    let meta: unknown;
    try {
      meta = JSON.parse(r.meta);
    } catch {
      metadata_off_contract++;
      continue;
    }
    if (!metadataOnContract(meta)) metadata_off_contract++;
    const mark = (meta as { facts_check?: { text_hash?: string } } | null)?.facts_check;
    if (mark?.text_hash && mark.text_hash !== textHash(r.body)) facts_checks_stale++;
  }

  return {
    entries: count(`SELECT count(*) AS n FROM content_items`),
    word_index_missing: count(
      `SELECT count(*) AS n FROM content_items c WHERE length(trim(coalesce(c.content_text_or_reference, ''))) > 0
         AND NOT EXISTS (SELECT 1 FROM content_fts f WHERE f.content_item_id = c.content_item_id)`,
    ),
    word_index_orphans: count(`SELECT count(*) AS n FROM content_fts f WHERE NOT EXISTS (SELECT 1 FROM content_items c WHERE c.content_item_id = f.content_item_id)`),
    vectors_waiting: meaning.entries - meaning.current,
    vectors_orphaned: count(
      `SELECT count(*) AS n FROM content_embeddings e LEFT JOIN content_items c ON c.content_item_id = e.content_item_id
       WHERE c.content_item_id IS NULL OR (e.owner_type = 'passage' AND e.content_hash <> c.content_hash)`,
    ),
    facts_checks_stale,
    fact_links_stale: count(
      `SELECT count(*) AS n FROM fact_links l LEFT JOIN content_items c ON c.content_item_id = l.content_item_id
       WHERE c.content_item_id IS NULL OR l.content_hash <> c.content_hash
          OR NOT EXISTS (SELECT 1 FROM facts_registry r WHERE r.fact_id = l.fact_id)`,
    ),
    metadata_off_contract,
  };
}

/** The problems worth a person's attention, as short phrases; empty when the library is healthy. */
export function healthProblems(h: LibraryHealth): string[] {
  const n = (v: number, one: string, many: string) => (v ? [`${v.toLocaleString()} ${v === 1 ? one : many}`] : []);
  return [
    ...n(h.word_index_missing + h.word_index_orphans, "word-index row out of step", "word-index rows out of step"),
    ...n(h.vectors_orphaned, "leftover vector", "leftover vectors"),
    ...n(h.facts_checks_stale, "facts check on old text", "facts checks on old text"),
    ...n(h.fact_links_stale, "stale fact link", "stale fact links"),
    ...n(h.metadata_off_contract, "entry with malformed search data", "entries with malformed search data"),
  ];
}
