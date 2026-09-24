import { describe, expect, it } from "vitest";
import { needsReview, type LibraryUsedRow } from "./library-used";

const row = (over: Partial<LibraryUsedRow>): LibraryUsedRow => ({
  id: "c", title: "t", content_type: "atomic_answer", version: 1, trust_status: "unreviewed", domain_tags: [], owner: null, owner_id: null,
  last_reviewed_at: null, usage_count: null, cited_by: [], changed_since_cited: false, review: null, losses_only: null, ...over,
});

describe("Library used: what a bulk send picks up", () => {
  it("picks an approved item that only ever appeared in lost bids (D-033)", () => {
    expect(needsReview(row({ trust_status: "approved_trusted", losses_only: 2 }))).toBe(true);
    expect(needsReview(row({ trust_status: "approved_trusted" }))).toBe(false);
  });

  it("picks an unapproved item with no open request", () => {
    expect(needsReview(row({}))).toBe(true);
  });

  it("skips an item that already has an open review request", () => {
    expect(needsReview(row({ review: { due_at: null, reviewer: "Ana" } }))).toBe(false);
  });

  it("skips an approved item unless it changed since the answer cited it", () => {
    expect(needsReview(row({ trust_status: "approved_trusted" }))).toBe(false);
    expect(needsReview(row({ trust_status: "approved_trusted", changed_since_cited: true }))).toBe(true);
  });

  it("skips items out of circulation, even though they still show", () => {
    expect(needsReview(row({ trust_status: "superseded" }))).toBe(false);
    expect(needsReview(row({ trust_status: "archived", changed_since_cited: true }))).toBe(false);
  });
});
