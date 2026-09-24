import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { approvalHoldFrom, cleanupFlags } from "./cleanup";
import { bulkTrustDecision } from "./bulk";
import { facetCounts, filterRows, sortRows } from "./facets";
import { loadLibraryRows } from "./load";
import { reviewQueue } from "./review-queue";

const NOW = new Date("2026-09-24T12:00:00Z");

describe("cleanupFlags", () => {
  it("reads what the refine and tagging passes found", () => {
    const flags = cleanupFlags({
      metadata: { refine: { duplicate_of: "x", conflicts_with: [{ id: "y" }], quality: ["pointer_only"] }, enrichment: { out_of_date: true, client_specific: true, at: "2026-09-23T00:00:00Z" }, not_in_export: true },
      last_reviewed_at: null,
    });
    expect(flags).toEqual(["folded", "conflict", "no_answer", "out_of_date", "one_client", "not_in_export"]);
    expect(approvalHoldFrom(flags)).toBe("folded into another entry");
    expect(cleanupFlags({ metadata: null, last_reviewed_at: null })).toEqual([]);
  });

  it("drops the out-of-date flag once a person reviewed the entry after the tagging pass", () => {
    const metadata = { enrichment: { out_of_date: true, at: "2026-09-23T00:00:00Z" } };
    expect(cleanupFlags({ metadata, last_reviewed_at: "2026-09-22T00:00:00Z" })).toEqual(["out_of_date"]);
    expect(cleanupFlags({ metadata, last_reviewed_at: "2026-09-24T00:00:00Z" })).toEqual([]);
    expect(approvalHoldFrom(["one_client", "not_in_export"])).toBeNull();
  });
});

describe("facts and family flags (D-051)", () => {
  it("flags a facts-check finding until a review after it, and marks a family variant but not its main answer", () => {
    const facts_check = { flags: [{ kind: "d3_certification", verdict: "blocked", claim_text: "ISO 27001 certified", detail: "" }], at: "2026-09-24T01:00:00Z" };
    expect(cleanupFlags({ metadata: { facts_check }, last_reviewed_at: null })).toEqual(["facts"]);
    expect(cleanupFlags({ metadata: { facts_check }, last_reviewed_at: "2026-09-24T02:00:00Z" })).toEqual([]);
    expect(approvalHoldFrom(["facts"])).toBe("states a fact the facts list disagrees with");
    expect(cleanupFlags({ metadata: { family: { main_id: "m", size: 3, probability: 0.9 } }, last_reviewed_at: null })).toEqual(["variant"]);
    expect(cleanupFlags({ metadata: { family: { main_id: "m", size: 3 } }, last_reviewed_at: null })).toEqual([]);
  });
});

function seed() {
  const db = openDb(":memory:");
  const base = { content_type: "atomic_answer" as const, content_text_or_reference: "Body text", origin: "responsive_export" };
  db.insert(S.content_items)
    .values([
      { ...base, title: "Heavy", content_hash: "1", usage_count: 2, metadata: { heavy_use: { count: 3 } } },
      { ...base, title: "Busy", content_hash: "2", usage_count: 40 },
      { ...base, title: "Folded copy", content_hash: "3", usage_count: 90, metadata: { refine: { duplicate_of: "x" } } },
      { ...base, title: "See attached", content_hash: "4", usage_count: 80, metadata: { refine: { quality: ["pointer_only"] } } },
      { ...base, title: "Retired", content_hash: "5", usage_count: 70, trust_status: "archived" },
      { ...base, title: "Sent back", content_hash: "6", usage_count: 1, trust_status: "review_needed" },
      { ...base, title: "Trusted", content_hash: "7", usage_count: 5, trust_status: "approved_trusted" },
    ])
    .run();
  return db;
}

const titles = (rows: { title: string }[]) => rows.map((r) => r.title);

describe("the Library list with cleanup (D-049)", () => {
  it("hides retired entries and folded copies unless asked", () => {
    const rows = loadLibraryRows(seed());
    expect(titles(filterRows(rows, {}, NOW))).not.toContain("Folded copy");
    expect(titles(filterRows(rows, {}, NOW))).not.toContain("Retired");
    expect(titles(filterRows(rows, { all: true }, NOW))).toHaveLength(7);
    expect(titles(filterRows(rows, { trust: ["archived"] }, NOW))).toEqual(["Retired"]);
    expect(titles(filterRows(rows, { cleanup: ["folded"] }, NOW))).toEqual(["Folded copy"]);
    // The facet still counts what it would find when picked.
    expect(facetCounts(rows, {}, NOW).trust.find((c) => c.value === "archived")?.count).toBe(1);
  });

  it("queues first reviews without folded copies or stubs, in review order", () => {
    const rows = loadLibraryRows(seed());
    const first = sortRows(filterRows(rows, { queue: "unreviewed" }, NOW), "priority");
    expect(titles(first)).toEqual(["Heavy", "Busy"]);
  });
});

describe("reviewQueue", () => {
  it("puts sent-back entries first, then first reviews, and counts each view", () => {
    const db = seed();
    const q = reviewQueue(db);
    expect(titles(q.rows)).toEqual(["Sent back", "Heavy", "Busy"]);
    expect(q.counts).toEqual({ all: 3, returned: 1, first: 2 });
    expect(titles(reviewQueue(db, "first").rows)).toEqual(["Heavy", "Busy"]);
  });

  it("drops an entry once it is decided on the review page, flags or not", () => {
    const db = seed();
    const heavy = reviewQueue(db).rows[1];
    const r = bulkTrustDecision(db, { ids: [heavy.id], choice: "approve_trusted", actor_id: "nikki.parker", hold: false });
    expect(r.ok).toBe(true);
    expect(titles(reviewQueue(db).rows)).toEqual(["Sent back", "Busy"]);
  });
});
