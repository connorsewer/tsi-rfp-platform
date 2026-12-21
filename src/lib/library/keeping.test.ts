import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { factStewardship } from "@/lib/facts/stewardship";
import { cycleWords, dueAt, filterKeeping, keepingOf, setCycle, setExpert, setWriter, statusCounts, undoKeeping, type KeepRow } from "./keeping";
import { libraryNeeds } from "./needs";
import { rechecksDue } from "./review-cadence";

const NOW = new Date("2026-11-18T15:00:00Z");
const SEVEN_MONTHS_AGO = "2026-04-10T15:00:00.000Z";
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "keeping-test" };

function person(db: Db, name: string, over: Partial<typeof S.people.$inferInsert> = {}) {
  return db.insert(S.people).values({ name, ...over }).returning().get().person_id;
}

function entry(db: Db, title: string, over: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: `${title} text`, content_hash: title, origin: "responsive_export", trust_status: "approved_trusted", ...over })
    .returning()
    .get().content_item_id;
}

/** An entry, a fact and a document, all with writer Joana and expert Lisa, all overdue; plus an entry migrated with only its old owner. */
function fixture() {
  const db = openDb(":memory:");
  const joana = person(db, "Joana Writer");
  const lisa = person(db, "Lisa Expert");
  const neil = person(db, "Neil Writer");
  const ids = {
    entry: entry(db, "Six months, checked seven months ago", { writer_id: joana, owner_id: lisa, review_cadence: "semiannual", last_reviewed_at: SEVEN_MONTHS_AGO }),
    document: entry(db, "SOC 2 report", { content_type: "attachment", origin: "document_library", writer_id: joana, owner_id: lisa, metadata: { valid_through: "2026-11-17" } }),
    migrated: entry(db, "Only an expert", { owner_id: lisa, last_reviewed_at: "2026-11-01T00:00:00.000Z" }),
    imported: entry(db, "Never checked", { trust_status: "imported_unreviewed", writer_id: neil }),
  };
  db.insert(S.facts_registry).values({ fact_id: "f-sites", label: "Sites", value_text: "12", source: "app", governance: "registry", as_of: "2025-01-01" }).run();
  db.insert(S.fact_stewardship).values({ fact_id: "f-sites", owner_id: lisa, writer_id: joana, review_every_days: 180, confirmed_at: SEVEN_MONTHS_AGO }).run();
  return { db, joana, lisa, neil, ids };
}

const keys = (rows: readonly KeepRow[]) => rows.map((r) => r.key).sort();

describe("D-554 one keeping model: one status, one filter, one Undo across entries, documents and facts", () => {
  it("shows the entry, the fact (stored at 180 days) and the expired document Overdue under Joana, with Lisa as the expert", () => {
    const { db, joana, lisa, ids } = fixture();
    const rows = keepingOf(db, NOW);
    const joanas = filterKeeping(rows, { writer: [joana], status: ["overdue"] });
    expect(keys(joanas)).toEqual([`document:${ids.document}`, `entry:${ids.entry}`, "fact:f-sites"].sort());
    expect(joanas.every((r) => r.expert === lisa && !r.expertFromArea)).toBe(true);
    // The same three answer for the expert, so a filter by either role agrees.
    expect(keys(filterKeeping(rows, { expert: [lisa], status: ["overdue"] }))).toEqual(keys(joanas));
    expect(statusCounts(filterKeeping(rows, { writer: [joana] })).overdue).toBe(3);
  });

  it("reads the same due dates the old readers do, so no page counts differently", () => {
    const { db, ids } = fixture();
    const rows = keepingOf(db, NOW);
    const entryRow = rows.find((r) => r.key === `entry:${ids.entry}`)!;
    expect(rechecksDue(db, NOW).find((r) => r.content_item_id === ids.entry)?.due).toBe(entryRow.dueAt);
    expect(factStewardship(db, NOW.getTime()).get("f-sites")?.due_at).toBe(rows.find((r) => r.key === "fact:f-sites")!.dueAt);
    expect(dueAt(SEVEN_MONTHS_AGO, { days: 180 })).toBe(rows.find((r) => r.key === "fact:f-sites")!.dueAt);
  });

  it("keeps a migrated entry's old owner as its Expert, with no writer", () => {
    const { db, lisa, ids } = fixture();
    const row = keepingOf(db, NOW).find((r) => r.key === `entry:${ids.migrated}`)!;
    expect(row).toMatchObject({ writer: null, expert: lisa, status: "current" });
    expect(keys(filterKeeping(keepingOf(db, NOW), { writer: ["none"] }))).toContain(`entry:${ids.migrated}`);
  });

  it("says Not checked yet for an entry nobody has decided in Signet", () => {
    const { db, neil, ids } = fixture();
    expect(keepingOf(db, NOW).find((r) => r.key === `entry:${ids.imported}`)).toMatchObject({ writer: neil, status: "not_checked" });
  });

  it("never stops a bid: an overdue entry is still offered to drafting", () => {
    const { db, ids } = fixture();
    // Retrieval reads approved entries by trust; the status is a record kept beside it.
    const item = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, ids.entry)).get()!;
    expect(item.trust_status).toBe("approved_trusted");
    expect(keepingOf(db, NOW).find((r) => r.key === `entry:${ids.entry}`)!.status).toBe("overdue");
  });

  it("takes back one bulk writer change across an entry and a fact with one Undo", () => {
    const { db, joana, neil, ids } = fixture();
    const done = setWriter(db, { items: [{ kind: "entry", id: ids.entry }, { kind: "fact", id: "f-sites" }], writer_id: neil, actor_id: "nikki.parker" });
    expect(done).toMatchObject({ ok: true, changed: 2 });
    expect(keys(filterKeeping(keepingOf(db, NOW), { writer: [neil] }))).toEqual([`entry:${ids.entry}`, `entry:${ids.imported}`, "fact:f-sites"].sort());
    const undone = undoKeeping(db, nikki, { batch_id: (done as { batch_id: string }).batch_id });
    expect(undone.ok).toBe(true);
    const back = filterKeeping(keepingOf(db, NOW), { writer: [joana] });
    expect(keys(back)).toContain(`entry:${ids.entry}`);
    expect(keys(back)).toContain("fact:f-sites");
    expect(undoKeeping(db, nikki, { batch_id: (done as { batch_id: string }).batch_id }).ok).toBe(false);
  });

  it("sets one cycle and one expert across kinds, each from the one list, and leaves a document's date alone", () => {
    const { db, neil, ids } = fixture();
    const cycle = setCycle(db, { items: [{ kind: "entry", id: ids.entry }, { kind: "fact", id: "f-sites" }, { kind: "document", id: ids.document }], every: 24, actor_id: "nikki.parker" });
    expect(cycle).toMatchObject({ ok: true, changed: 2 });
    const rows = keepingOf(db, NOW);
    expect(cycleWords(rows.find((r) => r.key === `entry:${ids.entry}`)!.cycle!)).toBe("Every 2 years");
    expect(cycleWords(rows.find((r) => r.key === "fact:f-sites")!.cycle!)).toBe("Every 2 years");
    expect(setExpert(db, { items: [{ kind: "fact", id: "f-sites" }, { kind: "entry", id: ids.migrated }], expert_id: neil, actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: 2 });
    expect(keys(filterKeeping(keepingOf(db, NOW), { expert: [neil] }))).toEqual([`entry:${ids.migrated}`, "fact:f-sites"].sort());
  });

  it("sends upkeep to the writer and a review to the expert, one person per item", () => {
    const { db, joana, lisa, ids } = fixture();
    db.update(S.content_items).set({ trust_status: "review_needed" }).where(eq(S.content_items.content_item_id, ids.migrated)).run();
    const needs = libraryNeeds(db, NOW);
    expect(needs.find((n) => n.key === `entry:${ids.entry}`)).toMatchObject({ owner: joana, ownerWhy: "writer" });
    expect(needs.find((n) => n.key === "fact:f-sites")).toMatchObject({ owner: joana, ownerWhy: "writer" });
    expect(needs.find((n) => n.key === `entry:${ids.migrated}`)).toMatchObject({ owner: lisa, ownerWhy: "expert" });
  });

  it("gives a writer's items to the expert while the writer is away, and to the expert rule when the writer left", () => {
    const { db, joana, lisa, ids } = fixture();
    db.update(S.people).set({ away_until: "2026-12-31" }).where(eq(S.people.person_id, joana)).run();
    expect(libraryNeeds(db, NOW).find((n) => n.key === `entry:${ids.entry}`)).toMatchObject({ owner: lisa, ownerWhy: "expert" });
    db.update(S.people).set({ away_until: null }).where(eq(S.people.person_id, joana)).run();
    // The directory marks a person leaving when their last area ended.
    db.insert(S.domain_owners).values({ person_id: joana, domain: "legal", role_type: "primary", effective_to: "2026-10-01" }).run();
    expect(libraryNeeds(db, NOW).find((n) => n.key === `entry:${ids.entry}`)).toMatchObject({ owner: lisa, ownerWhy: "expert" });
    expect(keepingOf(db, NOW).find((r) => r.key === `entry:${ids.entry}`)!.writer).toBeNull();
  });
});
