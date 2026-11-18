import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, fact_requests, fact_stewardship, fact_values, facts_registry, people } from "@/lib/domain/schema";
import { certificationsRow, checkLibraryFacts } from "@/lib/library/facts-check";
import { factLinkCounts } from "@/lib/library/fact-links";
import { contentHash } from "@/lib/retrieve/import";
import { deletedFactIds, deleteFact, factDeletePreview, undoFactDelete } from "./delete";

// D-539. Delete a fact nobody needs, with Undo; the KB import leaves it out after.
let n = 0;
const at = (): Principal => ({ person_id: "p-nikki", actor_id: "nikki.lead", role: "super_admin", via: "button", correlation_id: `fact_delete-${++n}` });

const row = (fact_id: string, label: string, value_text: string, source = "registry") => ({ fact_id, label, value_text, value_number: /^[\d,]+$/.test(value_text) ? Number(value_text.replace(/,/g, "")) : null, unit: label === "Sites" ? "sites" : null, source, governance: "verified", as_of: null, note: null });

function seed(): Db {
  const db = openDb(":memory:");
  db.insert(people).values([{ person_id: "p-nikki", name: "Nikki Lead" }, { person_id: "p-walt", name: "Walt Okafor" }]).run();
  db.insert(facts_registry)
    .values([
      row("unused", "Founding city", "Chicago"),
      row("reg-headcount", "Company headcount", "4,900"),
      row("certifications", "Certifications", "SOC 2 Type II"),
      row("reg-sites", "Sites", "20"),
      row("overlay-sites", "Sites", "22", "demo_overlay"),
    ])
    .run();
  db.insert(fact_stewardship).values({ fact_id: "unused", owner_id: "p-walt", review_every_days: 90, confirmed_at: "2026-10-01T12:00:00.000Z", confirmed_by: "walt.okafor" }).run();
  db.insert(fact_values).values({ fact_id: "unused", scope: "rfp", scope_id: "rfp-1", value_text: "Chicago, IL", set_by: "walt.okafor" }).run();
  db.insert(fact_requests).values({ request_id: "req-1", fact_id: "unused", value_text: "Chicago, Illinois", requested_by: "walt.okafor" }).run();
  return db;
}

const answer = (db: Db, body: string) =>
  db.insert(content_items).values({ title: body, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(body, body), origin: "responsive_export" }).run();

describe("deleting a fact (D-539)", () => {
  it("takes the fact, who keeps it and its RFP values, closes its requests, and Undo puts every one back", () => {
    const db = seed();
    expect(factDeletePreview(db, "unused")).toMatchObject({ label: "Founding city", stated_by: [], uncovers: null, goes: [{ count: 1 }, { count: 1 }, { count: 1 }] });
    const r = deleteFact(db, at(), { fact_id: "unused" });
    expect(r).toMatchObject({ ok: true, message: "Deleted Founding city." });
    expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "unused")).get()).toBeUndefined();
    expect(db.select().from(fact_stewardship).all()).toEqual([]);
    expect(db.select().from(fact_values).all()).toEqual([]);
    expect(db.select().from(fact_requests).get()).toMatchObject({ status: "dismissed", decided_by: "nikki.lead" });
    expect(deletedFactIds(db)).toEqual(new Set(["unused"]));

    expect(undoFactDelete(db, at(), { batch: (r as { batch: string }).batch })).toMatchObject({ ok: true, message: "Founding city is back." });
    expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "unused")).get()).toMatchObject({ value_text: "Chicago" });
    expect(db.select().from(fact_stewardship).get()).toMatchObject({ owner_id: "p-walt", review_every_days: 90, confirmed_by: "walt.okafor" });
    expect(db.select().from(fact_values).get()).toMatchObject({ scope_id: "rfp-1", value_text: "Chicago, IL" });
    expect(db.select().from(fact_requests).get()).toMatchObject({ status: "open", decided_by: null });
    expect(deletedFactIds(db)).toEqual(new Set());
    // A second press of the same Undo says so, and changes nothing.
    expect(undoFactDelete(db, at(), { batch: (r as { batch: string }).batch })).toMatchObject({ ok: false, message: "That fact is back already." });
  });

  it("Undo brings the fact back whole: every field of every row that went", () => {
    const db = seed();
    db.update(fact_stewardship).set({ backup_id: "p-nikki" }).where(eq(fact_stewardship.fact_id, "unused")).run();
    db.update(facts_registry).set({ governance: "external-safe", as_of: "2026-01-01", note: "From the 2025 report.", set_in_app: { label: { by: "walt.okafor", at: "2026-09-01T12:00:00.000Z" } } }).where(eq(facts_registry.fact_id, "unused")).run();
    const before = { fact: db.select().from(facts_registry).where(eq(facts_registry.fact_id, "unused")).get(), steward: db.select().from(fact_stewardship).all(), values: db.select().from(fact_values).all(), requests: db.select().from(fact_requests).all() };
    const r = deleteFact(db, at(), { fact_id: "unused" }) as { batch: string };
    expect(undoFactDelete(db, at(), { batch: r.batch })).toMatchObject({ ok: true });
    const after = { fact: db.select().from(facts_registry).where(eq(facts_registry.fact_id, "unused")).get(), steward: db.select().from(fact_stewardship).all(), values: db.select().from(fact_values).all(), requests: db.select().from(fact_requests).all() };
    expect(after).toEqual(before);
  });

  it("is refused while a Library answer states a fact of that name", async () => {
    const db = seed();
    answer(db, "TSI has 4,900 employees.");
    await checkLibraryFacts(db, null);
    expect(factLinkCounts(db).get("reg-headcount")?.answers).toBe(1);
    expect(deleteFact(db, at(), { fact_id: "reg-headcount" })).toEqual({ ok: false, message: "1 Library answer states Company headcount. Change or delete that answer first." });
    expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "reg-headcount")).get()).toBeDefined();
  });

  it("never deletes Certifications, which the compliance check reads", () => {
    const db = seed();
    expect(deleteFact(db, at(), { fact_id: "certifications" })).toMatchObject({ ok: false, message: expect.stringContaining("compliance check") });
  });

  it("says which value counts once an overlay goes, and guards the name, not only the row", async () => {
    const db = seed();
    expect(factDeletePreview(db, "overlay-sites")).toMatchObject({ uncovers: { fact_id: "reg-sites", value_text: "20" } });
    // An answer that states the overlay's value links to the name; neither row of that name goes.
    answer(db, "We run 22 sites.");
    await checkLibraryFacts(db, null);
    expect(factDeletePreview(db, "overlay-sites")?.stated_by).toEqual([{ id: expect.any(String), title: "We run 22 sites." }]);
    expect(deleteFact(db, at(), { fact_id: "overlay-sites" })).toMatchObject({ ok: false });
  });

  it("deletes a registry row a decision record replaced, though answers state the name: the value they are read against stays (D-551)", async () => {
    const db = seed();
    answer(db, "We run 22 sites.");
    await checkLibraryFacts(db, null);
    expect(factDeletePreview(db, "reg-sites")).toMatchObject({ stated_by: [], replaced_by: { fact_id: "overlay-sites", value_text: "22", decision_record: true } });
    expect(deleteFact(db, at(), { fact_id: "reg-sites" })).toMatchObject({ ok: true, message: "Deleted the old Sites row. The decision record still counts." });
    expect(factLinkCounts(db).get("overlay-sites")?.answers).toBe(1);
    expect(deletedFactIds(db)).toEqual(new Set(["reg-sites"]));
  });

  it("deletes the registry Certifications row a decision record replaced; the compliance check still reads the decision record (D-551)", () => {
    const db = seed();
    db.insert(facts_registry).values(row("demo-d3-certifications", "Certifications", "SOC 2 Type II; ISO 27001 aligned", "demo_overlay")).run();
    expect(certificationsRow(db)).toBe("SOC 2 Type II; ISO 27001 aligned");
    const r = deleteFact(db, at(), { fact_id: "certifications" }) as { batch: string };
    expect(r).toMatchObject({ ok: true, message: "Deleted the old Certifications row. The decision record still counts." });
    expect(certificationsRow(db)).toBe("SOC 2 Type II; ISO 27001 aligned");
    // The row that counts is still never deleted, and Undo puts the replaced row back beside it.
    expect(deleteFact(db, at(), { fact_id: "demo-d3-certifications" })).toMatchObject({ ok: false, message: expect.stringContaining("compliance check") });
    expect(undoFactDelete(db, at(), { batch: r.batch })).toMatchObject({ ok: true, message: "Certifications is back." });
    expect(certificationsRow(db)).toBe("SOC 2 Type II; ISO 27001 aligned");
  });

  it("an overlay with no answers goes, and the registry value counts again", () => {
    const db = seed();
    expect(deleteFact(db, at(), { fact_id: "overlay-sites" })).toMatchObject({ ok: true, message: "Deleted Sites. Sites reads 20 again, from the registry." });
  });

  it("Undo leaves the fact deleted when one of the same name was added since", () => {
    const db = seed();
    const r = deleteFact(db, at(), { fact_id: "unused" }) as { batch: string };
    db.insert(facts_registry).values(row("app-founding-city", "Founding city", "Chicago", "app")).run();
    expect(undoFactDelete(db, at(), { batch: r.batch })).toMatchObject({ ok: false, message: expect.stringContaining("Founding city again") });
    expect(deletedFactIds(db)).toEqual(new Set(["unused"]));
  });

  it("Undo keeps nobody's name on the fact for a person erased since", () => {
    const db = seed();
    const r = deleteFact(db, at(), { fact_id: "unused" }) as { batch: string };
    db.delete(people).where(eq(people.person_id, "p-walt")).run();
    expect(undoFactDelete(db, at(), { batch: r.batch })).toMatchObject({ ok: true });
    expect(db.select().from(fact_stewardship).get()).toMatchObject({ owner_id: null, review_every_days: 90 });
  });
});
