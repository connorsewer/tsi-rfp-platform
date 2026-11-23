import type { Db } from "@/lib/domain/db";
import { TRUST_STATUS } from "@/lib/domain/enums";
import { rawClient } from "@/lib/retrieve/fts";

/** Each trust status's place in this list weighs its entries in the stamp, so a change of status moves it. */
const TRUST_PLACES = `|${TRUST_STATUS.join("|")}|`;

/**
 * What the Inbox's matches read from the library, cheaply: its entries, their versions (every change of words is a
 * new version), each entry's trust status and whether it is a file, and the last edit or import event (a fold or a
 * refine pass marks entries without a new version). The Inbox keys its held matches on this (inbox.ts).
 *
 * Speed (APPROVE-STALL, 23 Nov): a recheck (an approval that sends an entry unchanged, or Rechecked on the Library)
 * writes a ledger row and an event but changes nothing a match reads, so it does not move the stamp. Before, it did,
 * and every approval that reached the library worked every Inbox match out again.
 */
export function libraryStamp(db: Db): string {
  const r = rawClient(db)
    .prepare(
      `SELECT count(*) AS n, total(version) AS v,
        total(rowid * instr(?, '|' || trust_status || '|')) AS t,
        total(CASE WHEN content_type = 'attachment' THEN rowid ELSE 0 END) AS a,
        (SELECT coalesce(max(sequence), 0) FROM workflow_events WHERE event_type IN ('content.edited', 'content.import_completed')) AS e
      FROM content_items`,
    )
    .get(TRUST_PLACES) as Record<string, number>;
  return `${r.n}:${r.v}:${r.t}:${r.a}:${r.e}`;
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
