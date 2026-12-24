import type { InboxCandidate } from "./inbox";

/**
 * D-627. From RFPs is a list of bids, each opened to decide its answers. One grouping serves the list, the header
 * count and the open bid's cards, so a row's count is always the cards it opens (D-156, D-254 keys).
 */
export interface InboxBid<C extends InboxCandidate = InboxCandidate> {
  /** The bid's key in `?bid=`. */
  key: string;
  rfp_id: string | null;
  /** The buyer or RFP, as the list names it. */
  name: string;
  /** The day the proposal was sent, when the answers came from one added proposal. */
  sent_at: string | null;
  /** The newest answer's day, for the order. */
  latest: string | null;
  items: C[];
}

/** A bid opened on From RFPs; `scroll` goes to its answers, for a pick (the page's first load starts at the top). */
export const bidHref = (key: string, scroll = true) => `/content/inbox?bid=${encodeURIComponent(key)}${scroll ? "#bid-answers" : ""}`;

/** The bid From RFPs opens: the one named in `?bid=` (kept when its answers are all decided, since it is named), else the newest. */
export const openBidKey = (bids: readonly InboxBid[], named: string | null): string | null => named ?? bids[0]?.key ?? null;

export const SHIPPED_NAME = "Reworded in proposals TSI sent";

/** Zoom-out step 5: an added proposal filed under an RFP (as final-pairs.ts reads it) is that RFP's row (`bidRow` for links). */
export const addedBidRow = (bid: string, rfp_id: string | null) => rfp_id ?? `bid:${bid}`;

const keyOf = (c: InboxCandidate) => (c.bid ? addedBidRow(c.bid, c.rfp_id) : c.source === "shipped_answer" ? "shipped" : (c.rfp_id ?? c.id));

/** The bids with answers to decide, newest first, each with its answers in the bid's order (D-618). */
export function inboxBids<C extends InboxCandidate>(candidates: readonly C[]): InboxBid<C>[] {
  const by = new Map<string, InboxBid<C>>();
  for (const c of candidates) {
    const key = keyOf(c);
    const g = by.get(key) ?? { key, rfp_id: c.bid || c.source !== "shipped_answer" ? c.rfp_id : null, name: c.source === "shipped_answer" && !c.bid ? SHIPPED_NAME : c.rfp_name, sent_at: null, latest: null, items: [] };
    if (c.bid && !g.sent_at) g.sent_at = c.at;
    g.items.push(c);
    if (c.at && (!g.latest || c.at > g.latest)) g.latest = c.at;
    by.set(key, g);
  }
  return [...by.values()]
    .map((g) => ({ ...g, items: g.items.toSorted((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity)) }))
    .toSorted((a, b) => (b.latest ?? "").localeCompare(a.latest ?? ""));
}

