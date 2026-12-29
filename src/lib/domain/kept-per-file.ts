import type BetterSqlite3 from "better-sqlite3";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";

const client = (db: Db | Tx): BetterSqlite3.Database => {
  const d = db as unknown as { $client?: BetterSqlite3.Database; session?: { client: BetterSqlite3.Database } };
  return (d.$client ?? d.session?.client)!;
};

type Kept = Map<string, unknown>;
const KEPT = Symbol.for("signet.kept_per_file");
const stores = () => ((globalThis as { [KEPT]?: { files: Map<string, Kept>; memory: WeakMap<BetterSqlite3.Database, Kept> } })[KEPT] ??= { files: new Map(), memory: new WeakMap() });

/**
 * One value per name for each database file, for the whole process. The server loads a module once for pages and
 * once for API routes, each with its own connection, so a value in a module or keyed by connection is worked out
 * twice. A stamp beside what is kept must come from the file, never from one connection's write counters
 * (`libraryListFingerprint`), which differ between connections. An in-memory database is its own.
 */
export function keptPerFile<T>(db: Db | Tx, name: string, make: () => T): T {
  const c = client(db);
  const { files, memory } = stores();
  const onDisk = !c.memory && c.name !== "";
  let kept = onDisk ? files.get(c.name) : memory.get(c);
  if (!kept) {
    kept = new Map();
    if (onDisk) files.set(c.name, kept);
    else memory.set(c, kept);
  }
  if (!kept.has(name)) kept.set(name, make());
  return kept.get(name) as T;
}

/** Tests only: what a new process starts with, over the same database. */
export function forgetKept(db: Db): void {
  const c = client(db);
  stores().files.delete(c.name);
  stores().memory.delete(c);
}
