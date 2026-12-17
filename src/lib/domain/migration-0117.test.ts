import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-576. Migration 0117 rebuilds `fact_stewardship` so `review_every_days` may be null (Never). It must
 * copy every row as it was: same count, same values, people links intact.
 */
const DIR = path.join(process.cwd(), "drizzle");
const TAG = "0117_never_cycle";

/** The drizzle folder with the journal cut before 0117, so a database can stand where live stands before it. */
function folderBefore(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig-0117-"));
  fs.cpSync(DIR, tmp, { recursive: true });
  const file = path.join(tmp, "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(file, "utf8")) as { entries: Array<{ tag: string }> };
  const at = journal.entries.findIndex((e) => e.tag === TAG);
  expect(at).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, at);
  fs.writeFileSync(file, JSON.stringify(journal));
  return tmp;
}

describe("migration 0117 (D-576)", () => {
  it("copies every fact_stewardship row unchanged, and then takes a null cycle", () => {
    const sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite);
    migrate(db, { migrationsFolder: folderBefore() });
    sqlite.prepare("INSERT INTO people (person_id, name, created_at) VALUES ('p1', 'Lisa', 'x'), ('p2', 'Joana', 'x')").run();
    const ins = sqlite.prepare("INSERT INTO fact_stewardship (fact_id, owner_id, backup_id, writer_id, review_every_days, confirmed_at, confirmed_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    ins.run("f1", "p1", "p2", "p2", 90, "2026-01-01T00:00:00.000Z", "lisa.expert", "2026-01-02T00:00:00.000Z");
    ins.run("f2", null, null, null, 365, null, null, "2026-02-02T00:00:00.000Z");
    ins.run("f3", "p2", null, "p1", 730, "2025-05-05T00:00:00.000Z", "joana.writer", "2026-03-03T00:00:00.000Z");
    // The columns 0117 copied, so a later migration that adds one (D-640) does not read as a change.
    const all = () => sqlite.prepare("SELECT fact_id, owner_id, backup_id, writer_id, review_every_days, confirmed_at, confirmed_by, updated_at FROM fact_stewardship ORDER BY fact_id").all();
    const before = all();

    migrate(db, { migrationsFolder: DIR });

    expect(all()).toEqual(before);
    sqlite.prepare("UPDATE fact_stewardship SET review_every_days = NULL WHERE fact_id = 'f1'").run();
    expect(sqlite.prepare("SELECT review_every_days FROM fact_stewardship WHERE fact_id = 'f1'").get()).toEqual({ review_every_days: null });
    // A new row still starts at a year, and the people links still hold.
    sqlite.prepare("INSERT INTO fact_stewardship (fact_id, updated_at) VALUES ('f4', 'x')").run();
    expect(sqlite.prepare("SELECT review_every_days FROM fact_stewardship WHERE fact_id = 'f4'").get()).toEqual({ review_every_days: 365 });
    expect(() => sqlite.prepare("UPDATE fact_stewardship SET owner_id = 'nobody' WHERE fact_id = 'f2'").run()).toThrow(/FOREIGN KEY/);
  });
});
