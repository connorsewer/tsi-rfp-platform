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

  // D-378 PR 2: Sent before holds only unreviewed entries (sent-before.ts reads that rule); the queue keeps them in order.
  const proven = new Map([
    ["a", { bids: 2, last: "2026-07-01", went: [] }],
    ["b", { bids: 2, last: "2026-08-01", went: [] }],
    ["d", { bids: 4, last: "2026-02-01", went: [] }],
  ]);

  it("lists Sent before entries, most bids then wins then the latest first", () => {
    const q = reviewQueue(db, "sent", rows, { evidence, proven });
    expect(q.rows.map((r) => r.id)).toEqual(["d", "b", "a"]);
    expect(q.counts.sent).toBe(3);
  });

  it("narrows every view to one owner", () => {
    const q = reviewQueue(db, "sent", rows, { evidence, proven, owner: "p1" });
    expect(q.rows.map((r) => r.id)).toEqual(["d", "a"]);
    expect(q.counts).toEqual({ all: 3, used: 3, returned: 1, first: 2, sent: 2 });
  });
});

describe("reviewQueue, most used (B6)", () => {
  const db = {} as never;
  const many = [
    ...Array.from({ length: 101 }, (_, i) => row(`u${i}`, i % 2 ? "imported_unreviewed" : "approved_trusted", null, 500 - i)),
    row("archived", "archived", null, 9999),
    row("rare", "imported_unreviewed", null, 1),
  ];
  it("lists the waiting entries among the 100 most used in use, most used first", () => {
    const q = reviewQueue(db, "used", many, { evidence: new Map(), proven: new Map() });
    // u100 is the 101st most used in use: outside the top 100. The archived one takes no slot.
    expect(q.rows[0].id).toBe("u1");
    expect(q.rows.map((r) => r.id)).not.toContain("u100");
    expect(q.rows.map((r) => r.id)).not.toContain("rare");
    expect(q.counts.used).toBe(50);
    expect(q.rows.every((r, i) => i === 0 || (q.rows[i - 1].used ?? 0) >= (r.used ?? 0))).toBe(true);
  });
});
