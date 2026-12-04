import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { libraryListFingerprint, libraryStamp } from "./fingerprint";
import { loadLibraryRows } from "./load";

const base = { content_type: "atomic_answer" as const, content_text_or_reference: "Body text", origin: "responsive_export" };

function seed(file = ":memory:") {
  const db = openDb(file);
  db.insert(S.content_items)
    .values([
      { ...base, title: "MFA", content_hash: "1", usage_count: 5 },
      { ...base, title: "RBAC", content_hash: "2", usage_count: 1 },
    ])
    .run();
  return db;
}

const used = (rows: ReturnType<typeof loadLibraryRows>, title: string) => rows.find((r) => r.title === title)?.used;

describe("loadLibraryRows, cached per content fingerprint", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("reuses the list while nothing is written, each caller with its own array", () => {
    const db = seed();
    const first = loadLibraryRows(db);
    const second = loadLibraryRows(db);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    // The same rows: the list was not built again.
    expect(second[0]).toBe(first[0]);
    // A caller changing its array leaves the next caller's alone.
    first.length = 0;
    expect(loadLibraryRows(db)).toHaveLength(2);
  });

  it("builds the list again after a new entry", () => {
    const db = seed();
    expect(loadLibraryRows(db)).toHaveLength(2);
    db.insert(S.content_items).values({ ...base, title: "Address", content_hash: "3" }).run();
    expect(loadLibraryRows(db).map((r) => r.title).sort()).toEqual(["Address", "MFA", "RBAC"]);
  });

  it("sees a write the Inbox's stamp misses: a use count and a facts check, with no library event", () => {
    const db = seed();
    const stamp = libraryStamp(db);
    const before = loadLibraryRows(db);
    expect(used(before, "MFA")).toBe(5);

    db.update(S.content_items).set({ usage_count: 6 }).where(eq(S.content_items.title, "MFA")).run();
    expect(libraryStamp(db)).toBe(stamp);
    expect(used(loadLibraryRows(db), "MFA")).toBe(6);

    db.update(S.content_items)
      .set({ metadata: sql`json_object('family', json_object('probability', 0.9))` })
      .where(eq(S.content_items.title, "RBAC"))
      .run();
    expect(loadLibraryRows(db).find((r) => r.title === "RBAC")?.cleanup).toContain("variant");
  });

  it("sees a write from another connection to the same file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-load-cache-"));
    dirs.push(dir);
    const file = path.join(dir, "lib.sqlite");
    const db = seed(file);
    const fingerprint = libraryListFingerprint(db);
    expect(used(loadLibraryRows(db), "RBAC")).toBe(1);

    const other = openDb(file);
    other.update(S.content_items).set({ usage_count: 9 }).where(eq(S.content_items.title, "RBAC")).run();

    expect(libraryListFingerprint(db)).not.toBe(fingerprint);
    expect(used(loadLibraryRows(db), "RBAC")).toBe(9);
  });

  it("keeps one list per database", () => {
    const a = seed();
    const b = seed();
    b.insert(S.content_items).values({ ...base, title: "Only in b", content_hash: "4" }).run();
    expect(loadLibraryRows(a)).toHaveLength(2);
    expect(loadLibraryRows(b)).toHaveLength(3);
    expect(loadLibraryRows(a)).toHaveLength(2);
  });

  it("shows an entry's new first words after its body or title changes, and keeps the others' as they were", () => {
    const db = seed();
    const opening = (title: string) => loadLibraryRows(db).find((r) => r.title === title)?.opening;
    expect(opening("MFA")).toBe("Body text");
    db.update(S.content_items).set({ content_text_or_reference: "Codes are sent by text message." }).where(eq(S.content_items.title, "MFA")).run();
    expect(opening("MFA")).toBe("Codes are sent by text message.");
    expect(opening("RBAC")).toBe("Body text");
    // A heading line that repeats the question goes, so the title is part of what the first words are made from.
    db.update(S.content_items).set({ content_text_or_reference: "Roles\nEach person gets one role." }).where(eq(S.content_items.title, "RBAC")).run();
    expect(opening("RBAC")).toBe("Roles. Each person gets one role.");
    db.update(S.content_items).set({ title: "Roles" }).where(eq(S.content_items.title, "RBAC")).run();
    expect(opening("Roles")).toBe("Each person gets one role.");
  });
});
