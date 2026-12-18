import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";

/**
 * Speed: work read from the record and kept until the next write. The mark is the connection's
 * `total_changes()` (every row this connection wrote) and `data_version` (another connection wrote), the
 * same pair the Library list and open work use, so a read-only stretch reuses the work and any write
 * works it out again. Nothing is kept inside a transaction: a write there that is rolled back moves the
 * mark but not the record, so work read in it could outlive the rollback.
 */
const client = (db: Db | Tx): BetterSqlite3.Database => {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return (d.$client ?? d.session?.client)!;
};

export function writeMark(db: Db | Tx): string {
  const c = client(db);
  const t = (c.prepare("SELECT total_changes() AS t").get() as { t: number }).t;
  return `${c.pragma("data_version", { simple: true }) as number}:${t}`;
}

const kept = new WeakMap<BetterSqlite3.Database, Map<string, { mark: string; value: unknown }>>();

/**
 * `read()` once per write mark, kept by `key` on the connection; one entry per key, replaced when the mark
 * moves. The value is shared by every caller until then, so it must not be changed by them: keep a function
 * or a value its callers only read. The key names what was read and for which RFP, never a request's own input.
 */
export function keptUntilWrite<T>(db: Db | Tx, key: string, read: () => T): T {
  const c = client(db);
  if (c.inTransaction) return read();
  const mark = writeMark(db);
  let byKey = kept.get(c);
  if (!byKey) kept.set(c, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit?.mark === mark) return hit.value as T;
  const value = read();
  byKey.set(key, { mark, value });
  return value;
}
