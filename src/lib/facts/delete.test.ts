import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { withoutReversed } from "@/lib/actions/reverse";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, fact_requests, fact_stewardship, fact_values, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { factLinkCounts } from "@/lib/library/fact-links";
import { contentHash } from "@/lib/retrieve/import";
import { deletedFactIds, deleteFact, factDeletePreview, statedWords, undoFactDelete } from "./delete";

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

/** The figure flags each answer's stored facts read keeps (an agreeing figure keeps none), in insert order. */
const verdicts = (db: Db) =>
  db
    .select({ meta: content_items.metadata })
    .from(content_items)
    .all()
    .map((r) => (typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta))
    .flatMap((meta) => ((meta as { facts_check?: { flags?: Array<{ kind: string; verdict: string }> } } | null)?.facts_check?.flags ?? []).filter((f) => f.kind === "number_check").map((f) => f.verdict));

/** Each answer's count of figures no fact states. */
const unregistered = (db: Db) =>
  db
    .select({ meta: content_items.metadata })
    .from(content_items)
    .all()
    .map((r) => ((typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta) as { facts_check?: { unregistered?: number } } | null)?.facts_check?.unregistered ?? 0);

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

  it("goes while Library answers state it, stops checking their figure, and Undo links them again (D-574)", async () => {
    const db = seed();
    answer(db, "TSI has 4,900 employees.");
    answer(db, "Our 4,900 employees serve clients.");
    await checkLibraryFacts(db, null);
    expect(factLinkCounts(db).get("reg-headcount")?.answers).toBe(2);
    expect(verdicts(db)).toEqual([]);
    const r = deleteFact(db, at(), { fact_id: "reg-headcount" });
    expect(r).toMatchObject({ ok: true, message: "Deleted Company headcount. Signet no longer checks it in 2 Library answers." });
    expect(unregistered(db)).toEqual([1, 1]);
    expect(factLinkCounts(db).get("reg-headcount")).toBeUndefined();
    if (!r.ok) throw new Error(r.message);
    expect(undoFactDelete(db, at(), { batch: r.batch })).toEqual({ ok: true, message: "Company headcount is back." });
    // Agreeing figures keep no flag, only their link.
    expect(verdicts(db)).toEqual([]);
    expect(unregistered(db)).toEqual([0, 0]);
    expect(factLinkCounts(db).get("reg-headcount")?.answers).toBe(2);
  });

  it("Undo says which answer changed since and is left to the next facts check (D-574)", async () => {
    const db = seed();
    answer(db, "TSI has 4,900 employees.");
    answer(db, "Our 4,900 employees serve clients.");
    await checkLibraryFacts(db, null);
    const r = deleteFact(db, at(), { fact_id: "reg-headcount" });
    if (!r.ok) throw new Error(r.message);
    const [first] = db.select().from(content_items).all();
    db.update(content_items).set({ content_text_or_reference: "TSI has 5,000 employees." }).where(eq(content_items.content_item_id, first.content_item_id)).run();
    expect(undoFactDelete(db, at(), { batch: r.batch })).toEqual({ ok: true, message: "Company headcount is back. 1 answer changed since and is checked at the next facts check." });
    expect(factLinkCounts(db).get("reg-headcount")?.answers).toBe(1);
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
    expect(factDeletePreview(db, "reg-sites")?.stated_by).toHaveLength(1);
    // The overlay still counts once the registry row goes, so the pane says nothing about answers.
    expect(statedWords(factDeletePreview(db, "reg-sites")!)).toBeNull();
    expect(statedWords(factDeletePreview(db, "overlay-sites")!)).toBeNull();
    // D-574: a row the overlay covers goes; the overlay still counts, so nothing is flagged.
    expect(deleteFact(db, at(), { fact_id: "reg-sites" })).toMatchObject({ ok: true, message: "Deleted Sites." });
    expect(verdicts(db)).toEqual([]);
    expect(factLinkCounts(db).get("overlay-sites")?.answers).toBe(1);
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

// D-580: Ask deletes a fact with the same act the page's button runs, and Undo this turn puts it back.
describe("deleting a fact by Ask, with Undo this turn (D-580)", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());
  const base: Principal = { person_id: "p-nikki", actor_id: "nikki.lead", role: "writer", via: "ask", correlation_id: "ask.nikki" };
  function turnOf(db: Db): Principal {
    const opened = openConversation(db, base, { scope: "library", rfp_id: null, title: "Facts" });
    if (!opened.ok) throw new Error(opened.message);
    const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Delete it." }], tier: "fast" });
    if (!started.ok) throw new Error(started.message);
    endTurn(db, started.turn_id, "done");
    return { ...base, correlation_id: started.turn_id, turn_id: started.turn_id };
  }
  const del = REGISTRY.fact_delete as unknown as ActionDef;
  const button: Principal = { ...base, via: "button", correlation_id: "b-1" };
  const standing = (db: Db, turn_id: string) => withoutReversed(db.select().from(workflow_events).orderBy(workflow_events.sequence).all()).filter((e) => e.correlation_id === turn_id).filter((e) => e.event_type.startsWith("fact.") || e.event_type === "library.facts_changed").map((e) => e.event_type);

  it("deletes a fact answers state, and Undo this turn links them again, leaving nothing of the turn standing", async () => {
    const db = seed();
    answer(db, "TSI has 4,900 employees.");
    answer(db, "Our 4,900 employees serve clients.");
    await checkLibraryFacts(db, null);
    const turn = turnOf(db);
    expect(await runAction(del, turn, { fact_id: "reg-headcount" }, { db })).toMatchObject({ ok: true, message: "Deleted Company headcount. Signet no longer checks it in 2 Library answers." });
    expect(unregistered(db)).toEqual([1, 1]);
    expect(undoTurn(db, button, turn.turn_id!)).toMatchObject({ ok: true, kept: [] });
    expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "reg-headcount")).get()).toBeDefined();
    expect(unregistered(db)).toEqual([0, 0]);
    expect(factLinkCounts(db).get("reg-headcount")?.answers).toBe(2);
    expect(standing(db, turn.turn_id!)).toEqual([]);
  });

  it("reads the answers again against the overlay put back, when the delete had uncovered the registry row", async () => {
    const db = seed();
    answer(db, "We run 22 sites.");
    await checkLibraryFacts(db, null);
    const turn = turnOf(db);
    expect(await runAction(del, turn, { fact_id: "overlay-sites" }, { db })).toMatchObject({ ok: true });
    expect(verdicts(db)).not.toEqual([]);
    expect(undoTurn(db, button, turn.turn_id!)).toMatchObject({ ok: true, kept: [] });
    expect(verdicts(db)).toEqual([]);
    expect(standing(db, turn.turn_id!)).toEqual([]);
  });

  it("never deletes Certifications from Ask either", async () => {
    const db = seed();
    expect(await runAction(del, turnOf(db), { fact_id: "certifications" }, { db })).toMatchObject({ ok: false, message: expect.stringContaining("compliance check") });
  });
});
