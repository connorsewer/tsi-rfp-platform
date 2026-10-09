import type { Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";

/**
 * Audit L-20. What the library looks like, cheaply: its entries, their versions and the trust
 * ledger, and the last library event (tags, folds, imports). Drafting and RFP events don't move it.
 * The Inbox keys its closest-entry memo on this (inbox.ts).
 */
export function libraryStamp(db: Db): string {
  const r = rawClient(db)
    .prepare(
      `SELECT count(*) AS n, total(version) AS v,
        (SELECT count(*) FROM verification_ledger) AS l,
        (SELECT coalesce(max(sequence), 0) FROM workflow_events WHERE related_object_type = 'content_item' OR event_type LIKE 'content.%') AS e
      FROM content_items`,
    )
    .get() as Record<string, number>;
  return `${r.n}:${r.v}:${r.l}:${r.e}`;
}

/**
 * G-30. The fingerprint the Library list is cached under: the Inbox's stamp, plus the
 * connection's write counters. The stamp alone misses writes that change what a list row shows
 * without a library event or a new version: a draft's use count, the facts check's flags, a stale
 * read, a family's probability, an expert's verdict. So any write since the last read (this
 * connection's `total_changes()`, another connection's through `data_version`) counts as a change;
 * a read-only stretch, which is most page loads, reuses the list.
 */
export function libraryListFingerprint(db: Db): string {
  const client = rawClient(db);
  const changes = (client.prepare("SELECT total_changes() AS t").get() as { t: number }).t;
  const version = client.pragma("data_version", { simple: true }) as number;
  return `${libraryStamp(db)}|${version}:${changes}`;
}
