import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_reads, package_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { destinations } from "./destinations";
import { headingPrints } from "./heading-print";
import { fileOfRows } from "./list-confirm";
import { headingPaths, inDocumentOrder } from "./outline";
import { outlineHeld } from "./outline-held";
import { nameRows } from "./row-name";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Harbor Point", issuer_name: "Harbor Point Authority", lifecycle_state: "package_ready" }).returning().get().rfp_id;
  let n = 0;
  const row = (kind: "heading" | "question", label: string, text: string, heading_level: number | null = null) =>
    db.insert(requirements).values({ rfp_id, ordinal: n++, kind, heading_level, source_label: label, requirement_text: text, normalized_requirement: text, category: "general", mandatory_level: "mandatory" }).returning().get().requirement_id;
  const h3 = row("heading", "3", "Scope", 1);
  const h31 = row("heading", "3.1", "Accounts", 2);
  const q = row("question", "3.1.1", "Describe the account system.");
  const h4 = row("heading", "4", "Staffing", 1);
  return { db, rfp_id, h3, h31, q, h4, held: () => outlineHeld(db, rfp_id, inDocumentOrder(db, rfp_id)) };
}

describe("the Requirements list's outline, kept while the outline is the same", () => {
  it("reuses the outline after a question's words change", () => {
    const { db, q, held } = setup();
    const first = held();
    db.update(requirements).set({ requirement_text: "Describe the toll account system." }).where(eq(requirements.requirement_id, q)).run();
    expect(held()).toBe(first);
  });

  it("works the outline out again when a row moves under another heading", () => {
    const { db, q, h3, h31, h4, held } = setup();
    expect(held().pathIds.get(q)).toEqual([h3, h31]);
    db.update(requirements).set({ ordinal: 10 }).where(eq(requirements.requirement_id, q)).run();
    expect(held().pathIds.get(q)).toEqual([h4]);
  });

  it("works the outline out again when a heading's words or a row's kind change", () => {
    const { db, q, h31, held } = setup();
    const first = held();
    db.update(requirements).set({ requirement_text: "Toll accounts" }).where(eq(requirements.requirement_id, h31)).run();
    const second = held();
    expect(second).not.toBe(first);
    db.update(requirements).set({ kind: "heading", heading_level: 3 }).where(eq(requirements.requirement_id, q)).run();
    expect(held()).not.toBe(second);
  });

  it("works the outline out again when a file is read again", () => {
    const { db, rfp_id, held } = setup();
    const first = held();
    const file = db.insert(package_items).values({ rfp_id, source_type: "portal_download", normalized_display_name: "RFP.pdf", original_filename: "RFP.pdf", mime_type: "application/pdf", captured_by: "x", storage_reference: "x" } as never).returning().get().package_item_id;
    db.insert(document_reads).values({ package_item_id: file, rfp_id, status: "read", read_at: "2030-01-01T00:00:00.000Z" } as never).run();
    expect(held()).not.toBe(first);
  });

  it("always says what a fresh read of the outline says, after any run of edits", () => {
    const { db, rfp_id, held } = setup();
    let seed = 7;
    const next = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let step = 0; step < 40; step++) {
      const rows = inDocumentOrder(db, rfp_id);
      const r = rows[next(rows.length)]!;
      const edits = [
        { ordinal: next(20) },
        { kind: r.kind === "heading" ? "question" : "heading", heading_level: r.kind === "heading" ? null : 1 + next(3) },
        { requirement_text: `Words ${step}` },
        { source_label: `${next(9)}.${next(9)}` },
      ] as const;
      db.update(requirements).set(edits[next(edits.length)] as never).where(eq(requirements.requirement_id, r.requirement_id)).run();
      const now = inDocumentOrder(db, rfp_id);
      const got = held();
      expect(new Map([...got.pathIds].map(([id, p]) => [id, [...p]]))).toEqual(new Map([...headingPaths(now)].map(([id, p]) => [id, p.map((h) => h.requirement_id)])));
      expect(got.names).toEqual(nameRows(now, fileOfRows(db, rfp_id, now)));
    }
  });

  it("gives places and prints the same answer as their own reads", () => {
    const { db, rfp_id } = setup();
    const rows = inDocumentOrder(db, rfp_id);
    const got = outlineHeld(db, rfp_id, rows);
    const byId = new Map(rows.map((r) => [r.requirement_id, r] as const));
    const paths = new Map(rows.map((r) => [r.requirement_id, (got.pathIds.get(r.requirement_id) ?? []).map((h) => byId.get(h)!)] as const));
    expect(destinations(db, rfp_id, undefined, { rows, fileOf: got.fileOf, labels: got.restored, paths })).toEqual(destinations(db, rfp_id));
    expect(headingPrints(db, rfp_id, { rows, paths })).toEqual(headingPrints(db, rfp_id));
  });
});
