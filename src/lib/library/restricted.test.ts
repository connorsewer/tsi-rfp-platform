import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, workflow_events } from "@/lib/domain/schema";
import { restrictedIds, restrictedOf, restrictedReasonsIn, restrictedWords, setRestricted } from "./restricted";

function seed() {
  const db = openDb(":memory:");
  const item = db
    .insert(content_items)
    .values({ title: "Client reference: City of Springfield", content_type: "atomic_answer", content_text_or_reference: "Contact Jane Roe.", content_hash: "h", origin: "responsive_export", metadata: { tags: "refs" } })
    .returning()
    .get();
  return { db, id: item.content_item_id };
}

describe("the restricted mark (D-141)", () => {
  it("marks, changes and lifts, one event each, and keeps the rest of the metadata", () => {
    const { db, id } = seed();
    expect(setRestricted(db, { content_item_id: id, restricted: false, actor_id: "nikki.parker" }).ok).toBe(false);
    expect(setRestricted(db, { content_item_id: id, restricted: true, reasons: ["client_contacts"], actor_id: "" }).ok).toBe(false);
    expect(setRestricted(db, { content_item_id: id, restricted: true, reasons: ["client_contacts"], actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(setRestricted(db, { content_item_id: id, restricted: true, reasons: ["client_contacts"], actor_id: "nikki.parker" }).ok).toBe(false);
    expect(setRestricted(db, { content_item_id: id, restricted: true, reasons: ["client_contacts", "registration_ids"], actor_id: "nikki.parker" }).ok).toBe(true);

    const row = db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;
    expect(row.metadata.tags).toBe("refs");
    expect(restrictedOf(row.metadata)).toMatchObject({ reasons: ["client_contacts", "registration_ids"], by: "nikki.parker" });
    expect(restrictedWords(restrictedOf(row.metadata)!)).toBe("a client reference with named contacts and tax, licence or registration numbers");
    expect(restrictedIds(db, [id, "not-an-entry"]).get(id)?.title).toBe("Client reference: City of Springfield");

    expect(setRestricted(db, { content_item_id: id, restricted: false, actor_id: "nikki.parker" }).ok).toBe(true);
    const lifted = db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;
    expect(restrictedOf(lifted.metadata)).toBeNull();
    expect(lifted.metadata.restricted_lifted).toMatchObject({ by: "nikki.parker" });
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.restricted_set")).all();
    expect(events.map((e) => e.new_state)).toEqual(["restricted", "restricted", "open"]);
  });

  it("reads a first guess from the words, and nothing from a plain answer", () => {
    const entry = (title: string, body: string, metadata: Record<string, unknown> = {}) => restrictedReasonsIn({ title, content_text_or_reference: body, metadata });
    expect(entry("Client references", "City of Springfield. Jane Roe, jane.roe@springfield.gov, (555) 123-4567")).toEqual(["client_contacts"]);
    expect(entry("Acme Health", "Contact on request.", { older_reference: true })).toEqual(["client_contacts"]);
    expect(entry("What is TSI's federal registration?", "UEI: ABCD12345678 and CAGE code 1AB23.")).toEqual(["registration_ids"]);
    expect(entry("Do you enforce MFA?", "Yes. Questions go to security@tsico.com.")).toEqual([]);
    expect(entry("How many references can you provide?", "Three, on request.")).toEqual([]);
  });
});
