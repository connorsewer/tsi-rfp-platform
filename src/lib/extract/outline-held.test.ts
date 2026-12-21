import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { inDocumentOrder } from "./outline";
import { outlineHeld } from "./outline-held";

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
});
