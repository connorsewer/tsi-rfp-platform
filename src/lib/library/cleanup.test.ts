import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { approvalHoldFrom, cleanupFlags } from "./cleanup";
import { beforeApprove } from "./before-approve";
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

describe("the pictures flag (M13)", () => {
  it("flags an answer the importer read as needing its pictures, in the list and before approval, without holding it back", () => {
    expect(cleanupFlags({ metadata: { image_dependent: true }, last_reviewed_at: null })).toEqual(["image_dependent"]);
    expect(approvalHoldFrom(["image_dependent"])).toBeNull();
    const db = openDb(":memory:");
    db.insert(S.content_items)
      .values([
        { content_type: "atomic_answer", content_text_or_reference: "Our org chart:\n[image 1]", origin: "responsive_export", title: "Org chart", content_hash: "a", metadata: { image_dependent: true } },
        { content_type: "atomic_answer", content_text_or_reference: "Plain words.", origin: "responsive_export", title: "Words", content_hash: "b" },
      ])
      .run();
    const rows = loadLibraryRows(db);
    expect(titles(filterRows(rows, { cleanup: ["image_dependent"] }, NOW))).toEqual(["Org chart"]);
    expect(facetCounts(rows, {}, NOW).cleanup.find((c) => c.value === "image_dependent")?.count).toBe(1);
    const id = rows.find((r) => r.title === "Org chart")!.id;
    expect(beforeApprove(db, id)?.notes).toEqual(["Leans on its pictures, so check the pictures went with it."]);
  });
});

describe("no recorded use (audit L-22)", () => {
  it("names imported answers with no Responsive use, never ones written here, and holds nothing back", () => {
    const db = openDb(":memory:");
    db.insert(S.content_items)
      .values([
        { content_type: "atomic_answer", content_text_or_reference: "a", origin: "responsive_export", title: "Unused", content_hash: "a" },
        { content_type: "atomic_answer", content_text_or_reference: "b", origin: "responsive_export", title: "Used", content_hash: "b", usage_count: 3 },
        { content_type: "atomic_answer", content_text_or_reference: "c", origin: "manual", title: "Written here", content_hash: "c" },
      ])
      .run();
    const rows = loadLibraryRows(db);
    expect(titles(filterRows(rows, { cleanup: ["never_used"] }, NOW))).toEqual(["Unused"]);
    expect(approvalHoldFrom(["never_used"])).toBeNull();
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
    expect(q.counts).toEqual({ all: 3, returned: 1, first: 2, sent: 0 });
    expect(titles(reviewQueue(db, "first").rows)).toEqual(["Heavy", "Busy"]);
  });

  it("drops an entry once it is decided on the review page, flags or not", () => {
    const db = seed();
    const heavy = reviewQueue(db).rows[1];
    const r = bulkTrustDecision(db, { ids: [heavy.id], choice: "approve_trusted", note: "Read it through", actor_id: "nikki.parker", hold: false });
    expect(r.ok).toBe(true);
    expect(titles(reviewQueue(db).rows)).toEqual(["Sent back", "Busy"]);
  });
});
