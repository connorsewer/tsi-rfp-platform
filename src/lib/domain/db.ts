import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";
import { instantOrNull } from "../time/zone";
import * as schema from "./schema";
import { applyPolicyValues } from "../policy/values";
import { clearLeftoverFlag, fillChain } from "./event-chain";
import { log } from "../log/logger";
import { loadTeamZone } from "../time/team-zone";
import { keepCountersIn } from "../shell/request-guard";
import { ensureDemoActor } from "./actor-kind";
import { registerEmailKey } from "@/lib/people/email-sql";
import { ensureFts } from "../retrieve/fts";

/** The hosted app is the node user; a root process on its database can leave a -wal or -shm only root can write. */
export const ROOT_ON_LIVE_DB =
  "Running as root on the live database. A -wal or -shm file this creates belongs to root and locks the site out until the next deploy. Run it as node: railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/...";

export const rootOnLiveDb = (file: string, uid: number | undefined) => uid === 0 && file !== ":memory:" && path.resolve(file).startsWith("/app/data/");

/**
 * One SQLite file, WAL mode, migrations applied at open. Tests pass ":memory:", and may pass `from`: the bytes of a
 * seeded in-memory database to start a copy from. The library search table (FTS5, `retrieve/fts.ts`) is made here too.
 */
export function openDb(file = process.env.DATABASE_PATH ?? "./data/rfp.sqlite", from?: Buffer) {
  // A fresh clone has no data/ folder, and SQLite will not create one.
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  if (rootOnLiveDb(file, process.getuid?.())) log.warn("db", ROOT_ON_LIVE_DB, { file });
  const snapshot = file === ":memory:" ? (from ?? migratedMemory) : undefined;
  const sqlite = snapshot ? new Database(snapshot) : new Database(file);
  // SQL compares addresses with the same key as code does (src/lib/people/email.ts).
  registerEmailKey(sqlite);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  // A background job and a person writing at once wait for each other instead of failing with "database is locked".
  sqlite.pragma("busy_timeout = 5000");
  // The WAL default: a commit is safe if the app crashes; only a power cut can lose the last one.
  sqlite.pragma("synchronous = NORMAL");
  // D-555: SQLite's default page cache is 2 MB per connection, far below the live file, so every read
  // went back to the disk. 64 MB per connection keeps the hot tables in memory; sorts and temp b-trees stay in memory too.
  sqlite.pragma("cache_size = -65536");
  sqlite.pragma("temp_store = MEMORY");
  const db = drizzle(sqlite, { schema });
  if (!snapshot) migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  ensureFts(db);
  // Keeps the query planner's statistics current (new indexes included); cheap, and a no-op when nothing changed.
  sqlite.pragma("optimize = 0x10002");
  storeDatesAsInstants(sqlite);
  // A declared-change flag a killed process left behind would disarm the triggers; clear it.
  const leftover = clearLeftoverFlag(db as unknown as Parameters<typeof clearLeftoverFlag>[0]);
  if (leftover.length) log.warn("event_chain", "cleared a declared-change flag left set", { reasons: leftover });
  // Events written before the chain get their hashes once, oldest first (new columns only).
  fillChain(db as unknown as Parameters<typeof fillChain>[0]);
  // D-447: with sign-in off, the one actor every press is written as is a person on People.
  if (file !== ":memory:") ensureDemoActor(db);
  if (file === ":memory:" && !snapshot) migratedMemory = sqlite.serialize();
  if (file === ":memory:") memoryDb.opened?.(db);
  return db;
}

/**
 * Called on each new in-memory database, after the snapshot is taken. Only the test setup sets it: it gives
 * the fixture people their `people` rows, so the writer reads them as people (D-447, src/test/setup.ts).
 */
export const memoryDb: { opened?: (db: Db) => void } = {};

/**
 * The first ":memory:" database a process opens, serialized right after migrations. Every later one
 * is built from these bytes, since running all migrations again is most of what a test spends on opening a db.
 * File databases always take the migrate path.
 */
let migratedMemory: Buffer | undefined;

const RFP_DATE_COLUMNS = ["release_datetime", "questions_deadline", "q_and_a_release_datetime", "pre_bid_datetime", "submission_deadline"] as const;

/**
 * D-052. RFP dates once stored a wall clock with no offset, which every reader then took in
 * the server's zone. Each is rewritten once as an instant read in the RFP's own zone (TSI's
 * when it names none). Idempotent: an instant already carries its "Z".
 */
function storeDatesAsInstants(sqlite: Database.Database) {
  const zoneless = RFP_DATE_COLUMNS.map((c) => `(${c} IS NOT NULL AND ${c} NOT LIKE '%Z' AND ${c} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]*')`).join(" OR ");
  const rows = sqlite.prepare(`SELECT rfp_id, submission_timezone, ${RFP_DATE_COLUMNS.join(", ")} FROM rfp_opportunities WHERE ${zoneless}`).all() as Record<string, string | null>[];
  if (!rows.length) return;
  const update = sqlite.transaction(() => {
    for (const row of rows) {
      for (const column of RFP_DATE_COLUMNS) {
        const value = row[column];
        if (!value || value.endsWith("Z")) continue;
        const instant = instantOrNull(value, row.submission_timezone);
        if (instant && instant !== value) sqlite.prepare(`UPDATE rfp_opportunities SET ${column} = ? WHERE rfp_id = ?`).run(instant, row.rfp_id);
      }
    }
  });
  update();
}
export type Db = ReturnType<typeof openDb>;

/**
 * The database as the app uses it: `openDb`, then what the app lays over it. Every caller that opens
 * the live database (the app through `getDb`, scripts, the agent's command line) opens it here, so none
 * reads the code's proposed policy values or the default zone instead of the ones a person set.
 * Tests and evals keep `openDb`, and start from the code's proposals.
 */
export function openAppDb(file?: string): Db {
  const db = openDb(file);
  // D-090: the policy values a super admin approved or changed, laid over the code's proposals.
  applyPolicyValues(db);
  // D-164: the team's time zone, for every time shown and every "today".
  loadTeamZone(db);
  // The request limits count in the database from here on, so a restart keeps them.
  keepCountersIn(db.$client);
  return db;
}

// ponytail: module-level singleton; fine for one laptop and one worker loop.
let _db: Db | undefined;
export function getDb(): Db {
  return (_db ??= openAppDb());
}
