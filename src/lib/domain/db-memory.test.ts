import { FIXTURE_PEOPLE } from "@/test/fixture-people";
import { clearFixturePeople } from "@/test/people";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import * as S from "./schema";

const shape = (db: ReturnType<typeof openDb>) =>
  db.$client.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
const migrations = (db: ReturnType<typeof openDb>) => db.$client.prepare("SELECT hash FROM __drizzle_migrations ORDER BY id").all();

describe("in-memory databases built from the first one's migrated copy", () => {
  it("carry the same schema and the same migration record as a database migrated from scratch", () => {
    const first = openDb(":memory:");
    const second = openDb(":memory:");
    const onDisk = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "db-memory-")), "rfp.sqlite");
    const migrated = openDb(onDisk);
    expect(shape(second)).toEqual(shape(migrated));
    expect(shape(first)).toEqual(shape(migrated));
    expect(migrations(second)).toEqual(migrations(migrated));
    expect(migrations(second).length).toBeGreaterThan(0);
    migrated.$client.close();
  });

  it("share nothing: a row written to one is not in the next, and the next still opens empty", () => {
    const a = openDb(":memory:");
    clearFixturePeople(a);
    a.insert(S.people).values({ name: "Written to a" }).run();
    const b = openDb(":memory:");
    expect(a.select().from(S.people).all()).toHaveLength(1);
    // The test setup gives each new database the fixture people, and nothing else (D-447).
    expect(b.select().from(S.people).all()).toHaveLength(FIXTURE_PEOPLE.length);
    expect(b.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  });
});
