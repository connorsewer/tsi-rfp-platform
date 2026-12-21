import { openDb, type Db } from "@/lib/domain/db";

/**
 * An eval's own in-memory database, closed when `work` ends, whether it returns or throws. SQLite keeps an
 * in-memory database outside the JavaScript heap, so the garbage collector frees an unclosed one late: eval:ci
 * once held every Ask scenario's database at once and lost its 16 GB runner. `scratch-db.test.ts` refuses any
 * other `openDb` in eval code.
 */
export async function inScratchDb<T>(work: (db: Db) => T | Promise<T>): Promise<T> {
  const db = openDb(":memory:");
  try {
    return await work(db);
  } finally {
    db.$client.close();
  }
}
