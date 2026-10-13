import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { countOrphans, pointersWithoutKeys } from "./orphans";

describe("id columns without a foreign key (map item 11)", () => {
  it("finds the schema's unkeyed pointers and the table each names", () => {
    const { pointers, unmapped } = pointersWithoutKeys(openDb(":memory:").$client);
    const at = (t: string, c: string) => pointers.find((p) => p.table === t && p.column === c);
    expect(at("ai_runs", "rfp_id")).toMatchObject({ target: "rfp_opportunities", targetColumn: "rfp_id" });
    expect(at("intake_events", "converted_rfp_id")).toMatchObject({ target: "rfp_opportunities", targetColumn: "rfp_id" });
    expect(at("requirements", "parent_requirement_id")).toMatchObject({ target: "requirements", targetColumn: "requirement_id" });
    expect(pointers.filter((p) => p.targetColumn === "ai_run_id").length).toBeGreaterThanOrEqual(14);
    // Not pointers: a table's own key, a column that already has its key, a sign-in name.
    expect(at("practice_rfps", "rfp_id")).toBeUndefined();
    expect(at("requirements", "rfp_id")).toBeUndefined();
    expect(pointers.some((p) => p.column === "actor_id")).toBe(false);
    expect(unmapped).toContainEqual({ table: "tasks", column: "owner_id" });
  });

  it("counts the values that point at nothing", () => {
    const db = new Database(":memory:");
    db.exec(`create table parents (parent_id text primary key);
      create table kids (kid_id text primary key, parent_id text, older_kid_id text);
      insert into parents values ('p1');
      insert into kids values ('k1', 'p1', null), ('k2', 'gone', 'k1'), ('k3', null, 'gone');`);
    const { counts } = countOrphans(db);
    expect(counts).toEqual([
      { table: "kids", column: "parent_id", target: "parents", targetColumn: "parent_id", rows: 2, orphans: 1 },
      { table: "kids", column: "older_kid_id", target: "kids", targetColumn: "kid_id", rows: 2, orphans: 1 },
    ]);
  });
});
