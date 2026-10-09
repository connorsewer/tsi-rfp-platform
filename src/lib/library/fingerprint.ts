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
 * G-30. The fingerprint the Library list is cached under: the library's shape (entries, versions,
 * ledger) plus the connection's write counters. Counts alone miss writes that change what a list row
 * shows without a new entry or version: a draft's use count, the facts check's flags, a stale read, a
 * family's probability, an expert's verdict. So any write since the last read (this connection's
 * `total_changes()`, another connection's through `data_version`) counts as a change; a read-only
 * stretch, which is most page loads, reuses the list. The Inbox stamp's last-library-event term is
 * left out: any event is a write, so the counters already see it, and it has no index to read from.
 * `total_changes()` is 32-bit and wraps after about 2.1 billion changes; a wrap lands on a different
 * value at the next read, so it still reads as a change.
 */
export function libraryListFingerprint(db: Db): string {
  const client = rawClient(db);
  const r = client
    .prepare("SELECT count(*) AS n, total(version) AS v, (SELECT count(*) FROM verification_ledger) AS l, total_changes() AS t FROM content_items")
    .get() as Record<string, number>;
  const version = client.pragma("data_version", { simple: true }) as number;
  return `${r.n}:${r.v}:${r.l}|${version}:${r.t}`;
}
