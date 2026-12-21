import { createHash } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";

/**
 * What the Inbox's matches read from the library: each entry's title, version (every change of words is a new one),
 * trust status, whether it is a file, and the marks that keep it out of a search (a fold, a quality mark, an
 * expert's hold), plus the last edit or import event. The Inbox keys its held matches on this (inbox.ts). A recheck
 * writes a ledger row and an event but changes nothing a match reads, so it does not move the stamp. The search's
 * ranking inputs (use counts, outcome signals) are left out on purpose: they only reorder close entries, and the
 * next change to the library works the matches out again.
 */
export function libraryStamp(db: Db): string {
  const r = rawClient(db)
    .prepare(
      `SELECT group_concat(
          rowid || ':' || version || ':' || title || ':' || trust_status || ':' || content_type || ':' ||
          coalesce(json_extract(metadata, '$.refine.duplicate_of'), '') || ':' ||
          coalesce(json_extract(metadata, '$.refine.quality'), '') || ':' ||
          (json_extract(metadata, '$.expert_hold') IS NOT NULL),
          '|' ORDER BY rowid) AS rows,
        (SELECT coalesce(max(sequence), 0) FROM workflow_events WHERE event_type IN ('content.edited', 'content.import_completed')) AS e
      FROM content_items`,
    )
    .get() as { rows: string | null; e: number };
  return `${createHash("sha1").update(r.rows ?? "").digest("hex")}:${r.e}`;
}

/**
 * The fingerprint the Library list is cached under: the library's shape (entries, versions,
 * ledger) plus the connection's write counters. Counts alone miss writes that change what a list row
 * shows without a new entry or version: a bid sent (Used, D-256), the facts check's flags, a stale read, a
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
