import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { NONE, SENT_BEFORE, facetCounts, filterRows, hasFilters, parseLibraryParams, sortRows } from "./facets";
import { libraryHealth, loadLibraryRows } from "./load";

const NOW = new Date("2026-09-23T12:00:00Z");

function seed() {
  const db = openDb(":memory:");
  const base = { content_type: "atomic_answer" as const, content_text_or_reference: "Body text", origin: "responsive_export" };
  db.insert(S.content_items)
    .values([
      { ...base, title: "MFA", content_hash: "1", line_of_business_tags: ["ARM"], domain_tags: ["information_security"], usage_count: 50, last_used_at: "2026-07-01" },
      { ...base, title: "RBAC", content_hash: "2", line_of_business_tags: ["ARM", "HCRCM"], domain_tags: ["information_security", "compliance"], usage_count: 10, trust_status: "review_needed" },
      { ...base, title: "Address", content_hash: "3", line_of_business_tags: ["OTHER"], domain_tags: ["company_information"], usage_count: 295, last_used_at: "2026-07-13" },
      { ...base, title: "Pricing model", content_hash: "4", line_of_business_tags: ["HCRCM"], domain_tags: [], usage_count: null, trust_status: "approved_trusted", last_reviewed_at: "2026-09-13T12:00:00Z", owner_id: "joana.budish" },
      { ...base, title: "Canada office", content_hash: "5", line_of_business_tags: [], domain_tags: ["company_information"], usage_count: 3, origin: "kb_wiki", content_type: "narrative", next_review_due_at: "2026-10-01T00:00:00Z", last_reviewed_at: "2026-09-03T12:00:00Z" },
    ])
    .run();
  db.insert(S.workflow_events).values({ correlation_id: "c", event_type: "content.import_completed", actor_type: "system", actor_id: "retrieve.importAll", event_at: "2026-09-21T21:00:00.000Z" }).run();
  return db;
}

describe("loadLibraryRows", () => {
  it("returns every item as a lean row with tags, body length and the answer's first words, no body", () => {
    const rows = loadLibraryRows(seed());
    expect(rows).toHaveLength(5);
    const mfa = rows.find((r) => r.title === "MFA")!;
    expect(mfa).toMatchObject({ trust: "imported_unreviewed", lob: ["ARM"], topic: ["information_security"], used: 50, length: 9, origin: "responsive_export", opening: "Body text" });
    expect(Object.keys(mfa)).not.toContain("content_text_or_reference");
  });
});

describe("filterRows and facetCounts", () => {
  const rows = loadLibraryRows(seed());

  it("counts every value with no filters, most common first, and puts untagged rows under none", () => {
    const f = facetCounts(rows, {}, NOW);
    expect(f.lob).toEqual([
      { value: "ARM", count: 2 },
      { value: "HCRCM", count: 2 },
      { value: "OTHER", count: 1 },
      { value: NONE, count: 1 },
    ]);
    expect(f.topic.find((o) => o.value === NONE)?.count).toBe(1);
    expect(f.trust[0]).toEqual({ value: "imported_unreviewed", count: 3 });
    expect(f.origin).toEqual([
      { value: "responsive_export", count: 4 },
      { value: "kb_wiki", count: 1 },
    ]);
  });

  it("ORs values inside a facet and ANDs across facets", () => {
    expect(filterRows(rows, { lob: ["ARM", "OTHER"] }, NOW).map((r) => r.title).sort()).toEqual(["Address", "MFA", "RBAC"]);
    expect(filterRows(rows, { lob: ["ARM"], topic: ["compliance"] }, NOW).map((r) => r.title)).toEqual(["RBAC"]);
    expect(filterRows(rows, { lob: ["HCRCM"], trust: ["approved_trusted"] }, NOW).map((r) => r.title)).toEqual(["Pricing model"]);
    expect(filterRows(rows, { topic: [NONE] }, NOW).map((r) => r.title)).toEqual(["Pricing model"]);
  });

  it("filters by owner, with No owner for the rest", () => {
    expect(filterRows(rows, { owner: ["joana.budish"] }, NOW).map((r) => r.title)).toEqual(["Pricing model"]);
    expect(facetCounts(rows, {}, NOW).owner).toEqual([
      { value: NONE, count: 4 },
      { value: "joana.budish", count: 1 },
    ]);
    expect(parseLibraryParams({ owner: "joana.budish" }).filters.owner).toEqual(["joana.budish"]);
  });

  it("counts a facet over the rows matching the other facets, so sibling options keep their counts", () => {
    const f = facetCounts(rows, { lob: ["ARM"], topic: ["information_security"] }, NOW);
    // LOB counts ignore the LOB filter but respect topic: MFA (ARM), RBAC (ARM, HCRCM).
    expect(f.lob).toEqual([
      { value: "ARM", count: 2 },
      { value: "HCRCM", count: 1 },
    ]);
    // Topic counts respect LOB = ARM.
    expect(f.topic).toEqual([
      { value: "information_security", count: 2 },
      { value: "compliance", count: 1 },
    ]);
    expect(f.trust).toEqual([
      { value: "imported_unreviewed", count: 1 },
      { value: "review_needed", count: 1 },
    ]);
  });

  it("keeps a selected value listed at zero so it can be cleared", () => {
    const f = facetCounts(rows, { lob: ["VETVANTAGE"] }, NOW);
    expect(f.lob.find((o) => o.value === "VETVANTAGE")).toEqual({ value: "VETVANTAGE", count: 0 });
    expect(filterRows(rows, { lob: ["VETVANTAGE"] }, NOW)).toHaveLength(0);
  });

  it("applies queues on top of facets", () => {
    expect(filterRows(rows, { queue: "review" }, NOW).map((r) => r.title)).toEqual(["RBAC"]);
    expect(filterRows(rows, { queue: "expiring" }, NOW).map((r) => r.title)).toEqual(["Canada office"]);
    expect(filterRows(rows, { queue: "review", lob: ["OTHER"] }, NOW)).toHaveLength(0);
    expect(facetCounts(rows, { queue: "review" }, NOW).lob).toEqual([
      { value: "ARM", count: 1 },
      { value: "HCRCM", count: 1 },
    ]);
  });
});

describe("the Sent before filter (D-378 PR 2)", () => {
  it("is its own filter, so the Trust filter still lists a Sent before entry as Unreviewed", () => {
    const rows = loadLibraryRows(seed()).map((r, i) => (i === 0 ? { ...r, trust: "imported_unreviewed", sent: { bids: 2, last: "2026-10-01", went: [] } } : r));
    const unreviewed = rows.filter((r) => r.trust === "imported_unreviewed").length;
    expect(filterRows(rows, { trust: ["imported_unreviewed"] }, NOW)).toHaveLength(unreviewed);
    expect(filterRows(rows, { sent: [SENT_BEFORE] }, NOW).map((r) => r.id)).toEqual([rows[0].id]);
    expect(facetCounts(rows, {}, NOW).sent).toEqual([{ value: SENT_BEFORE, count: 1 }]);
  });
});

describe("sortRows", () => {
  const rows = loadLibraryRows(seed());
  it("sorts by use, recent use, title and least recently reviewed", () => {
    expect(sortRows(rows, "used").map((r) => r.title)).toEqual(["Address", "MFA", "RBAC", "Canada office", "Pricing model"]);
    expect(sortRows(rows, "recent").map((r) => r.title).slice(0, 2)).toEqual(["Address", "MFA"]);
    expect(sortRows(rows, "title")[0].title).toBe("Address");
    const reviewed = sortRows(rows, "reviewed").map((r) => r.title);
    expect(reviewed.slice(-2)).toEqual(["Canada office", "Pricing model"]);
  });
});

describe("parseLibraryParams", () => {
  it("reads comma lists, queue, sort and q, and drops unknown values", () => {
    const p = parseLibraryParams(new URLSearchParams("lob=ARM,HCRCM&topic=legal&queue=review&sort=title&q=%20mfa%20&origin="));
    expect(p.filters).toEqual({ lob: ["ARM", "HCRCM"], topic: ["legal"], queue: "review" });
    expect(p.sort).toBe("title");
    expect(p.q).toBe("mfa");
    expect(hasFilters(p.filters)).toBe(true);
    const q = parseLibraryParams({ queue: "nope", sort: "bogus" });
    expect(q.filters).toEqual({});
    expect(q.sort).toBeNull();
    expect(hasFilters(q.filters)).toBe(false);
  });
});

describe("libraryHealth", () => {
  it("counts approved, owned, reviewed with the median, review queue, expiring and the last import", () => {
    const h = libraryHealth(seed(), NOW);
    expect(h).toMatchObject({ total: 5, approved: 1, owned: 1, reviewed: 2, stale: 0, withReviewDates: 1, reviewNeeded: 1, expiring: 1, lastImportAt: "2026-09-21T21:00:00.000Z" });
    expect(h.medianDaysSinceReview).toBe(15);
  });

  it("leaves out retired entries and copies folded into another entry", () => {
    const db = seed();
    const base = { content_type: "atomic_answer" as const, content_text_or_reference: "Body text", origin: "responsive_export" };
    db.insert(S.content_items)
      .values([
        { ...base, title: "Old MFA", content_hash: "6", trust_status: "archived", owner_id: "joana.budish" },
        { ...base, title: "MFA copy", content_hash: "7", trust_status: "approved_trusted", metadata: { refine: { duplicate_of: "x" } } },
      ])
      .run();
    expect(libraryHealth(db, NOW)).toMatchObject({ total: 5, approved: 1, owned: 1 });
  });

  it("says nothing was reviewed with a null median, never a zero", () => {
    const db = openDb(":memory:");
    expect(libraryHealth(db, NOW)).toMatchObject({ total: 0, reviewed: 0, medianDaysSinceReview: null, lastImportAt: null });
  });
});
