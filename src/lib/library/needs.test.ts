import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { factStewardship } from "@/lib/facts/stewardship";
import { verdictsToConfirm } from "./expert-verdicts";
import { loadLibraryRows } from "./load";
import { libraryNeeds, needsFor, needsOfNobody, NEED_FLAGS } from "./needs";
import { rechecksDue } from "./review-cadence";

const NOW = new Date("2026-11-18T15:00:00Z");
const OLD = "2026-01-05T00:00:00.000Z";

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

/**
 * The fixture covers every owner path: an owner, an owner away with the area covering, an owner away with
 * nobody to cover, an owner who left, an area owner, nobody; a fact with an owner, one whose owner is
 * away (backup takes it) and one with nobody; and one entry with two reasons.
 */
function fixture() {
  const db = openDb(":memory:");
  const ana = person(db, "Ana Owner");
  const away = person(db, "Ben Away", { away_until: "2026-12-31" });
  const lone = person(db, "Cy Away Alone", { away_until: "2026-12-31" });
  const gone = person(db, "Dee Left");
  const area = person(db, "Eve Area");
  const backup = person(db, "Fay Backup");
  db.insert(S.domain_owners).values({ person_id: area, domain: "pricing", role_type: "primary" }).run();
  // Dee's only ownership ended: the directory marks her leaving.
  db.insert(S.domain_owners).values({ person_id: gone, domain: "legal", role_type: "primary", effective_to: "2026-10-01" }).run();

  const ids = {
    owned: entry(db, "Owned and flagged", { owner_id: ana, metadata: { refine: { duplicate_of: "x" } } }),
    awayCovered: entry(db, "Away owner, area covers", { owner_id: away, domain_tags: ["pricing"], trust_status: "review_needed" }),
    awayAlone: entry(db, "Away owner, nobody covers", { owner_id: lone, domain_tags: ["hr"], trust_status: "review_needed" }),
    leaver: entry(db, "Owner left", { owner_id: gone, trust_status: "review_needed" }),
    areaOnly: entry(db, "Area owns it", { domain_tags: ["pricing"], last_reviewed_at: OLD }),
    nobody: entry(db, "Nobody owns it", { trust_status: "review_needed" }),
    // Two reasons: an out-of-date read both flags it and brings its recheck round early.
    twoReasons: entry(db, "Two reasons", { owner_id: ana, last_reviewed_at: "2026-09-01T00:00:00.000Z", next_review_due_at: "2027-09-01T12:00:00.000Z", metadata: { enrichment: { out_of_date: true, at: "2026-10-01T00:00:00.000Z" } } }),
    sent: entry(db, "Sent before", { owner_id: ana, trust_status: "imported_unreviewed" }),
    verdict: entry(db, "Expert said yes", { owner_id: ana, trust_status: "review_needed" }),
    retired: entry(db, "Retired", { owner_id: ana, trust_status: "archived", metadata: { refine: { duplicate_of: "x" } } }),
    quiet: entry(db, "Nothing to do", { owner_id: ana, last_reviewed_at: "2026-11-01T00:00:00.000Z" }),
  };
  db.insert(S.shipped_answers)
    .values({ bid_key: "b1", buyer: "Buyer", shipped_on: "2026-06-01", kind: "question", question: "q", answer_text: "a", piece_hash: "p1", source_file: "f.docx", ordinal: 1, content_item_id: ids.sent, match: "same" })
    .run();
  db.insert(S.review_requests)
    .values({ token_hash: "t1", target_type: "content_item", target_id: ids.verdict, reviewer_person_id: area, requested_by: "nikki.parker", expires_at: "2026-12-01T00:00:00.000Z", status: "completed", completed_at: "2026-11-16T15:00:00.000Z", action: "approve_accurate" })
    .run();

  for (const [fact_id, label] of [["f-own", "Employees"], ["f-away", "Sites"], ["f-none", "Years"], ["f-current", "Clients"]] as const) {
    db.insert(S.facts_registry).values({ fact_id, label, value_text: "1", source: "app", governance: "registry", as_of: "2025-01-01" }).run();
  }
  db.insert(S.fact_stewardship).values({ fact_id: "f-own", owner_id: ana }).run();
  db.insert(S.fact_stewardship).values({ fact_id: "f-away", owner_id: away, backup_id: backup }).run();
  db.insert(S.fact_stewardship).values({ fact_id: "f-current", owner_id: ana, confirmed_at: "2026-11-01T00:00:00.000Z" }).run();
  return { db, people: { ana, away, lone, gone, area, backup }, ids };
}

describe("D-548 needs a person: every old reader's item is found once, and the counts agree", () => {
  it("finds every item the existing checks name, each once, with one owner", () => {
    const { db, people, ids } = fixture();
    const items = libraryNeeds(db, NOW);
    const keys = items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);

    // Each reader's items are all on the list.
    const want = [
      ...rechecksDue(db, NOW).map((r) => `entry:${r.content_item_id}`),
      ...verdictsToConfirm(db).map((v) => `entry:${v.content_item_id}`),
      ...loadLibraryRows(db)
        .filter((r) => r.trust === "review_needed" || (r.trust !== "archived" && r.cleanup.some((f) => NEED_FLAGS.includes(f as never))))
        .map((r) => `entry:${r.id}`),
      `entry:${ids.sent}`,
      ...[...factStewardship(db, NOW.getTime()).values()].filter((s) => !s.due_at || Date.parse(s.due_at) <= NOW.getTime()).map((s) => `fact:${s.fact_id}`),
    ];
    for (const k of want) expect(keys).toContain(k);
    expect(keys).not.toContain(`entry:${ids.retired}`);
    expect(keys).not.toContain(`entry:${ids.quiet}`);
    expect(keys).not.toContain("fact:f-current");

    const owner = (k: string) => items.find((i) => i.key === k)?.owner ?? null;
    expect(owner(`entry:${ids.owned}`)).toBe(people.ana);
    expect(owner(`entry:${ids.awayCovered}`)).toBe(people.area);
    expect(owner(`entry:${ids.awayAlone}`)).toBe(people.lone);
    expect(owner(`entry:${ids.leaver}`)).toBeNull();
    expect(owner(`entry:${ids.areaOnly}`)).toBe(people.area);
    expect(owner(`entry:${ids.nobody}`)).toBeNull();
    expect(owner("fact:f-own")).toBe(people.ana);
    expect(owner("fact:f-away")).toBe(people.backup);
    expect(owner("fact:f-none")).toBeNull();

    // One entry, two reasons, in the fixed order.
    expect(items.find((i) => i.key === `entry:${ids.twoReasons}`)?.reasons).toEqual(["cleanup", "recheck"]);
    expect(items.find((i) => i.key === `entry:${ids.verdict}`)?.reasons).toEqual(["expert_verdict", "review_needed"]);
  });

  it("splits the whole list between people and nobody, with no item counted twice", () => {
    const { db, people } = fixture();
    const items = libraryNeeds(db, NOW);
    const owners = [...new Set(items.map((i) => i.owner).filter((o): o is string => !!o))];
    const total = owners.reduce((n, o) => n + needsFor(items, [o]).length, 0) + needsOfNobody(items).length;
    expect(total).toBe(items.length);

    // A viewer goes by two ids (actor id and People row); either matches, nothing counts twice.
    expect(needsFor(items, ["ana.owner", people.ana]).length).toBe(needsFor(items, [people.ana]).length);
  });
});
