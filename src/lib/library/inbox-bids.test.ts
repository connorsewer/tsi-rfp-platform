import { describe, expect, it } from "vitest";
import type { InboxCandidate } from "./inbox";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { inboxBids, openBidKey, SHIPPED_NAME } from "./inbox-bids";
import { bidName } from "./inbox-bid-name";

const c = (id: string, over: Partial<InboxCandidate>): InboxCandidate => ({
  id, source: "approved_answer", rfp_id: null, rfp_name: "", bid: null, requirement_id: null, label: null, place: null,
  question: id, text: id, by: null, at: null, kind: "create", match: null, parts: null, names_client: null, domains: [], lob: "arm", flags: [],
  ...over,
});

const list = [
  c("a1", { source: "shipped_answer", bid: "b1", rfp_name: "Lakeview Water District", at: "2026-11-12T00:00:00Z", place: 2 }),
  c("a2", { source: "shipped_answer", bid: "b1", rfp_name: "Lakeview Water District", at: "2026-11-12T00:00:00Z", place: 1 }),
  c("w1", { rfp_id: "r-wv", rfp_name: "Harbor County Health System", at: "2026-12-02T00:00:00Z" }),
  c("s1", { source: "shipped_answer", rfp_name: "Cedar State Revenue", at: "2025-01-01T00:00:00Z" }),
  c("w2", { rfp_id: "r-wv", rfp_name: "Harbor County Health System", at: "2026-12-01T00:00:00Z" }),
];

describe("D-627: From RFPs as a list of bids", () => {
  it("opening one bid gives only its answers, and its row count is its cards", () => {
    const bids = inboxBids(list);
    const wv = bids.find((b) => b.key === "r-wv")!;
    expect(wv.items.map((i) => i.id).sort()).toEqual(["w1", "w2"]);
    const ri = bids.find((b) => b.key === "bid:b1")!;
    expect(ri.items.map((i) => i.id)).toEqual(["a2", "a1"]); // the bid's own order
    expect(ri.sent_at).toBe("2026-11-12T00:00:00Z");
  });

  it("a final added from its RFP joins that RFP's row (zoom-out step 5)", () => {
    const bids = inboxBids([...list, c("f1", { source: "shipped_answer", bid: "b2", rfp_id: "r-wv", rfp_name: "Harbor County Health System", at: "2026-12-03T00:00:00Z" })]);
    expect(bids.filter((b) => b.rfp_id === "r-wv").map((b) => [b.key, b.items.length, b.sent_at])).toEqual([["r-wv", 3, "2026-12-03T00:00:00Z"]]);
  });

  it("the header's total is the sum of the rows, after every decision", () => {
    let open = [...list];
    while (open.length) {
      expect(inboxBids(open).reduce((n, b) => n + b.items.length, 0)).toBe(open.length);
      open = open.slice(1);
    }
    expect(inboxBids(open)).toEqual([]);
  });

  it("lists the newest bid first, and rewordings from older proposals under one name", () => {
    const bids = inboxBids(list);
    expect(bids.map((b) => b.key)).toEqual(["r-wv", "bid:b1", "shipped"]);
    expect(bids[2]).toMatchObject({ name: SHIPPED_NAME, rfp_id: null, sent_at: null });
  });

  it("opens the newest bid in place when none is named, and keeps a named bid open after its last answer leaves", () => {
    const bids = inboxBids(list);
    expect(openBidKey(bids, null)).toBe("r-wv");
    expect(openBidKey(bids, "bid:b1")).toBe("bid:b1");
    expect(openBidKey(inboxBids(list.filter((x) => x.bid !== "b1")), "bid:b1")).toBe("bid:b1");
    expect(openBidKey([], null)).toBeNull();
  });
});

describe("D-627: a decided bid keeps its name", () => {
  it("names an RFP's bid from its record, and older rewordings by their heading", () => {
    const db = openDb(":memory:");
    const r = db.insert(rfp_opportunities).values({ rfp_name: "North Ridge University Student Accounts", issuer_name: "North Ridge University", line_of_business: "ARM" } as never).returning().get();
    expect(bidName(db, r.rfp_id)).toBe("North Ridge University Student Accounts");
    expect(bidName(db, "shipped")).toBe(SHIPPED_NAME);
    expect(bidName(db, "bid:nothing")).toBeNull();
  });
});
