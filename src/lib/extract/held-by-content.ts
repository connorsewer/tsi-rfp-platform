import type BetterSqlite3 from "better-sqlite3";
import { eq, max } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { document_reads } from "@/lib/domain/schema";

const KEPT = 12;
const held = new WeakMap<BetterSqlite3.Database, Map<string, { key: string; value: unknown }>>();

const clientOf = (db: Db | Tx): BetterSqlite3.Database | undefined => {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return d.$client ?? d.session?.client;
};

/** Each row's `parts`, and the files' last cut when files matter. The whole text, not a hash: client pages import this. */
export function contentKey<R>(db: Db | Tx, rfp_id: string, rows: readonly R[], parts: (r: R) => readonly unknown[], files = true): string {
  const cut = !files ? "" : db.select({ at: max(document_reads.read_at) }).from(document_reads).where(eq(document_reads.rfp_id, rfp_id)).get()?.at ?? "";
  return cut + "\u0002" + rows.map((r) => parts(r).join("\u0001")).join("\u0002");
}

export function heldByContent<T>(db: Db | Tx, name: string, key: string, work: () => T): T {
  const c = clientOf(db);
  if (!c) return work();
  let kept = held.get(c);
  if (!kept) held.set(c, (kept = new Map()));
  const hit = kept.get(name);
  kept.delete(name);
  if (hit?.key === key) {
    kept.set(name, hit);
    return hit.value as T;
  }
  const value = work();
  kept.set(name, { key, value });
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  return value;
}
