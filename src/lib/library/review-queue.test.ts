import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import type { LibraryRow } from "./facets";
import { reviewQueue } from "./review-queue";
import type { ShippedEvidence } from "./shipped";

const row = (id: string, trust: string, owner: string | null, used = 0): LibraryRow => ({
  id,
  title: id,
  trust,
  lob: [],
  topic: [],
  used,
  lastUsed: null,
  lastReviewed: null,
  nextReview: null,
  owner,
  origin: "responsive",
  type: "answer",
  length: 100,
  shelf: "answers",
  summary: null,
  cleanup: [],
  heavy: false,
});

const ev = (bids: number, won: number, last_shipped: string): ShippedEvidence => ({ bids, won, last_shipped });

describe("reviewQueue, sent in bids (D-155)", () => {
  const db = openDb(":memory:");
  const rows = [
    row("a", "imported_unreviewed", "p1", 9),
    row("b", "imported_unreviewed", "p2"),
    row("c", "review_needed", "p1"),
    row("d", "imported_unreviewed", "p1"),
    row("e", "approved_trusted", "p1"),
  ];
  const evidence = new Map([
    ["b", ev(2, 0, "2026-07-01")],
    ["c", ev(2, 1, "2026-03-01")],
    ["d", ev(5, 0, "2026-02-01")],
    ["e", ev(9, 9, "2026-09-01")],
  ]);

  it("lists entries waiting on a person that went out in bids, most bids then wins first", () => {
    const q = reviewQueue(db, "sent", rows, { evidence });
    expect(q.rows.map((r) => r.id)).toEqual(["d", "c", "b"]);
    expect(q.counts.sent).toBe(3);
  });

  it("narrows every view to one owner", () => {
    const q = reviewQueue(db, "sent", rows, { evidence, owner: "p1" });
    expect(q.rows.map((r) => r.id)).toEqual(["d", "c"]);
    expect(q.counts).toEqual({ all: 3, returned: 1, first: 2, sent: 2 });
  });
});
