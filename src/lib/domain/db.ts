import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";

/**
 * One SQLite file, WAL mode, migrations applied at open. Tests pass ":memory:".
 * FTS5 tables are plain SQL migrations in ./drizzle (retrieve module owns them).
 */
export function openDb(file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite") {
  // A fresh clone has no data/ folder, and SQLite will not create one.
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return db;
}
export type Db = ReturnType<typeof openDb>;

// ponytail: module-level singleton; fine for one laptop and one worker loop.
let _db: Db | undefined;
export function getDb(): Db {
  return (_db ??= openDb());
}
