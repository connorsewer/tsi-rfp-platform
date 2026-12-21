import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, domain_owners, people, workflow_events } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { acceptEveryOwnerSuggestion, acceptOwnerSuggestions, askOwner, everySuggested, ownerSuggestions, suggestedEntries, suggestOwner } from "./owner-suggest";
import { undoBulkChange } from "./bulk";

function seed(db: Db) {
  const person = (name: string, department: string) => db.insert(people).values({ name, department }).returning().get();
  const dani = person("Dani Smathers", "InfoSec");
  const patty = person("Patty Peterson", "InfoSec");
  const ernest = person("Ernest Samuel", "Finance");
  const grace = person("Grace Jordan", "Finance / Healthcare");
  const own = (p: { person_id: string }, domain: string, role_type: "primary" | "backup", subdomain: string | null, line_of_business: "HCRCM" | null = null) =>
    db.insert(domain_owners).values({ person_id: p.person_id, domain, subdomain, role_type, line_of_business }).run();
  own(dani, "information_security", "primary", "Information security: policies");
  own(patty, "information_security", "backup", "Information security: policies");
  own(ernest, "finance", "primary", "Finance: financial statements");
  own(grace, "finance", "primary", "Finance: healthcare billing", "HCRCM");
  const item = (title: string, domain_tags: string[], extra: Partial<typeof content_items.$inferInsert> = {}) =>
    db
      .insert(content_items)
      .values({ title, content_type: "atomic_answer", content_text_or_reference: `${title} answer.`, content_hash: contentHash(title, "x"), origin: "responsive_export", domain_tags, ...extra })
      .returning()
      .get();
  return {
    dani,
    grace,
    ernest,
    mfa: item("Do you require MFA?", ["information_security"]),
    soc: item("Provide your SOC 2 report", ["information_security", "compliance"], { line_of_business_tags: ["OTHER"] }),
    hcBilling: item("Healthcare - How do you bill patients?", ["finance"], { line_of_business_tags: ["HCRCM"] }),
    audited: item("Provide audited financials", ["finance"]),
    training: item("Describe agent training", ["training"]),
    untagged: item("Anything else?", []),
    owned: item("Encryption at rest", ["information_security"], { owner_id: dani.person_id }),
    archived: item("Old fax policy", ["information_security"], { trust_status: "archived" }),
  };
}

describe("owner suggestions (D-042)", () => {
  it("names the map's owner for the topic and line of business, with the backup", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    expect(suggestOwner(db, s.mfa)).toMatchObject({ name: "Dani Smathers", backup: "Patty Peterson", subject: "Information security: policies" });
    // The line of business picks the healthcare owner over the general one.
    expect(suggestOwner(db, s.hcBilling)?.name).toBe("Grace Jordan");
    expect(suggestOwner(db, s.audited)?.name).toBe("Ernest Samuel");
    expect(suggestOwner(db, s.owned)).toBeNull();
    expect(suggestOwner(db, s.archived)).toBeNull();
    expect(suggestOwner(db, s.training)).toBeNull();
  });

  it("uses the subject area the tagging pass read, when it is sure enough (D-045)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const read = (p: number) => ({ enrichment: { subject_suggestion: { value: "Finance: healthcare billing", probability: p } } });
    // No line of business says healthcare, but the subject does.
    expect(suggestOwner(db, { ...s.audited, metadata: read(0.9) })).toMatchObject({ name: "Grace Jordan", subject: "Finance: healthcare billing" });
    expect(suggestOwner(db, { ...s.audited, metadata: read(0.4) })?.name).toBe("Ernest Samuel");
    // An untagged entry with a subject still gets a suggestion.
    expect(suggestOwner(db, { ...s.untagged, metadata: { enrichment: { subject_suggestion: { value: "Information security: policies", probability: 0.8 } } } })?.name).toBe("Dani Smathers");
  });

  it("groups by person and counts what the map cannot cover", () => {
    const db = openDb(":memory:");
    seed(db);
    const s = ownerSuggestions(db);
    expect(s.groups.map((g) => [g.name, g.count])).toEqual([
      ["Dani Smathers", 2],
      ["Ernest Samuel", 1],
      ["Grace Jordan", 1],
    ]);
    expect(s.suggested).toBe(4);
    expect(s.no_topic).toBe(1);
    expect(s.uncovered).toEqual({ training: 1 });
  });

  it("assigns one person's suggestions under the actor, on the record, and nothing else", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = acceptOwnerSuggestions(db, { person_id: s.dani.person_id, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, assigned: 2 });
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, s.soc.content_item_id)).get()!.owner_id).toBe(s.dani.person_id);
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, s.audited.content_item_id)).get()!.owner_id).toBeNull();
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.owner_assigned")).all();
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.actor_id === "nikki.parker" && e.reason === "Suggested from the expert map: Information security: policies")).toBe(true);
    expect(acceptOwnerSuggestions(db, { person_id: s.dani.person_id, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("assigns every expert's suggestions in one batch under the actor, and Undo takes them all back (B6)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    expect(everySuggested(db).map((e) => e.name).sort()).toEqual(["Dani Smathers", "Dani Smathers", "Ernest Samuel", "Grace Jordan"]);
    const r = acceptEveryOwnerSuggestion(db, { actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ assigned: 4, people: 3 });
    const owner = (id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.owner_id;
    expect(owner(s.mfa.content_item_id)).toBe(s.dani.person_id);
    expect(owner(s.hcBilling.content_item_id)).toBe(s.grace.person_id);
    expect(owner(s.audited.content_item_id)).toBe(s.ernest.person_id);
    // Nothing the map can't cover, and nothing retired, is touched.
    expect(owner(s.training.content_item_id)).toBeNull();
    expect(owner(s.archived.content_item_id)).toBeNull();
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.owner_assigned")).all();
    expect(events.every((e) => e.actor_id === "nikki.parker" && e.correlation_id === r.batch_id)).toBe(true);
    expect(acceptEveryOwnerSuggestion(db, { actor_id: "nikki.parker" }).ok).toBe(false);
    expect(undoBulkChange(db, { batch_id: r.batch_id, actor_id: "nikki.parker", may_edit: true })).toMatchObject({ ok: true, changed: 4 });
    expect(owner(s.mfa.content_item_id)).toBeNull();
  });

  it("assigns as one bulk batch, so Undo takes every assignment back", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = acceptOwnerSuggestions(db, { person_id: s.dani.person_id, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    expect(r.batch_id).toMatch(/^bulk-/);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.owner_assigned")).all();
    expect(events.every((e) => e.correlation_id === r.batch_id)).toBe(true);
    expect(undoBulkChange(db, { batch_id: r.batch_id, actor_id: "nikki.parker", may_edit: true })).toMatchObject({ ok: true, changed: 2 });
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, s.soc.content_item_id)).get()!.owner_id).toBeNull();
  });

  it("lists a group's entries with what each matched on, and assigns only the ticked ones", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    db.update(content_items)
      .set({ metadata: { enrichment: { subject_suggestion: { value: "Information security: policies", probability: 0.8 } } } })
      .where(eq(content_items.content_item_id, s.mfa.content_item_id))
      .run();
    const list = suggestedEntries(db, s.dani.person_id);
    expect(list.map((e) => [e.title, e.basis])).toEqual([
      ["Do you require MFA?", "subject"],
      ["Provide your SOC 2 report", "topic"],
    ]);
    expect(list.every((e) => e.subject === "Information security: policies")).toBe(true);

    // An id outside the person's suggestions is ignored, not assigned to them.
    const r = acceptOwnerSuggestions(db, { person_id: s.dani.person_id, actor_id: "nikki.parker", content_item_ids: [s.mfa.content_item_id, s.audited.content_item_id] });
    expect(r).toMatchObject({ ok: true, assigned: 1 });
    const ownerOf = (id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.owner_id;
    expect(ownerOf(s.mfa.content_item_id)).toBe(s.dani.person_id);
    expect(ownerOf(s.soc.content_item_id)).toBeNull();
    expect(ownerOf(s.audited.content_item_id)).toBeNull();
    expect(acceptOwnerSuggestions(db, { person_id: s.dani.person_id, actor_id: "nikki.parker", content_item_ids: [] })).toEqual({ ok: false, message: "Choose at least one entry." });
  });
});

describe("Ask the owner to confirm (B6)", () => {
  const roster = new Map([["p-ana", "Ana Ruiz"]]);
  it("names the owner when they are someone else on the People list", () => {
    expect(askOwner("p-ana", "p-me", roster)).toEqual({ id: "p-ana", name: "Ana Ruiz" });
  });
  it("offers nothing to the owner themselves, for no owner, or for someone no longer listed", () => {
    expect(askOwner("p-ana", "p-ana", roster)).toBeNull();
    expect(askOwner(null, "p-me", roster)).toBeNull();
    expect(askOwner("p-gone", "p-me", roster)).toBeNull();
  });
});
