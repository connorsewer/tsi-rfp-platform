import { openAppDb, type Db } from "@/lib/domain/db";
import { rawClient } from "@/lib/retrieve/fts";

/**
 * Opens the database for an agent read. `query_only` makes SQLite itself refuse any write,
 * so a bug in an op can't change data, whatever it calls.
 */
export function openReadOnly(file?: string): Db {
  const db = openAppDb(file);
  rawClient(db).pragma("query_only = ON");
  return db;
}
