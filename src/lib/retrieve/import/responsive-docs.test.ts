import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { contentHash } from "./index";
import { retireMissing } from "./responsive-docs";

function library(n: number, trust = "imported_unreviewed") {
  const db = openDb(":memory:");
  for (let i = 0; i < n; i++) {
    const title = `Q${i}`;
    const body = `Answer ${i}`;
    db.insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", origin_ref: `id-${i}`, trust_status: trust as "imported_unreviewed" })
      .run();
  }
  return db;
}
const ids = (from: number, to: number) => new Set(Array.from({ length: to - from }, (_, k) => `id-${from + k}`));
const row = (db: ReturnType<typeof openDb>, ref: string) => db.select().from(content_items).where(eq(content_items.origin_ref, ref)).get()!;

describe("retireMissing (adversarial H5)", () => {
  it("archives the few answers a full export no longer has", () => {
    const db = library(100);
    const r = retireMissing(db, ids(0, 95), "2026-09-24T12:00:00Z");
    expect(r).toMatchObject({ refused: null });
    expect(r.archived).toHaveLength(5);
    expect(row(db, "id-99").trust_status).toBe("archived");
    expect(row(db, "id-99").metadata).toMatchObject({ not_in_export: { archived: true } });
  });

  it("archives nothing when a partial export is missing too much of the library", () => {
    const db = library(300);
    const r = retireMissing(db, ids(0, 150), "2026-09-24T12:00:00Z");
    expect(r).toMatchObject({ archived: [], flagged: [], refused: 150 });
    expect(row(db, "id-299").trust_status).toBe("imported_unreviewed");
  });

  it("restores an answer that is back in the export, and only drops the note on a reviewed one", () => {
    const db = library(100);
    retireMissing(db, ids(0, 95), "2026-09-24T12:00:00Z");
    db.update(content_items).set({ trust_status: "approved_trusted", metadata: { not_in_export: { archived: false, at: "x" } } }).where(eq(content_items.origin_ref, "id-0")).run();
    const r = retireMissing(db, ids(0, 100), "2026-09-25T12:00:00Z");
    expect(r.restored).toHaveLength(5);
    expect(row(db, "id-99").trust_status).toBe("imported_unreviewed");
    expect(row(db, "id-99").metadata).not.toHaveProperty("not_in_export");
    expect(row(db, "id-0").trust_status).toBe("approved_trusted");
    expect(row(db, "id-0").metadata).not.toHaveProperty("not_in_export");
  });
});
