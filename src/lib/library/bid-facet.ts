import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, shipped_answers } from "@/lib/domain/schema";
import { sha256Hex } from "@/lib/text/hash";
import { addedFromOf } from "./added-from";
import { bidsByEntryCached } from "./used";

/**
 * D-616. The Library's Bid filter: the bids an entry went out in, as `bidsByEntry` (shipped.ts) reads them for Used,
 * so the filter and the entry's count never disagree. A bid is an RFP id, or `download:<bid_key>` for a proposal
 * added without one.
 */

const DOWNLOAD = "download:";

/**
 * The bid as a filter value. Values travel in the URL split on commas, and a proposal's bid key carries the buyer's
 * name, which may hold one, so a proposal's value is a short hash of its key. An RFP id has no comma and stays as it is.
 */
export const bidValue = (bid: string): string => (bid.startsWith(DOWNLOAD) ? `p${sha256Hex(bid.slice(DOWNLOAD.length)).slice(0, 12)}` : bid);

/** Per entry, the Bid filter's values; an entry that went out in no bid is left out. */
export function entryBids(db: Db): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [item, bids] of bidsByEntryCached(db)) out.set(item, [...bids.keys()].map(bidValue));
  return out;
}

/** D-643: per entry, the Added from bid filter's value; an entry with no From RFPs add is left out. */
export function entryAddedFrom(db: Db): Map<string, string> {
  const out = new Map<string, string>();
  for (const [item, bid] of addedFromOf(db)) out.set(item, bidValue(bid));
  return out;
}

const day = (on: string) => new Date(`${on.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Each bid's name as the Bid and Added from bid filters show it: a Signet bid's name and due day, a proposal's buyer and the day it was sent. */
export function bidNames(db: Db): Record<string, string> {
  const rfps = new Set<string>();
  const keys = new Set<string>();
  const name = (b: string) => (b.startsWith(DOWNLOAD) ? keys.add(b.slice(DOWNLOAD.length)) : rfps.add(b));
  for (const bids of bidsByEntryCached(db).values()) for (const b of bids.keys()) name(b);
  for (const b of addedFromOf(db).values()) name(b);
  const out: Record<string, string> = {};
  if (rfps.size)
    for (const r of db
      .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, due: rfp_opportunities.submission_deadline, created: rfp_opportunities.created_at })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, [...rfps]))
      .all())
      out[r.id] = `${r.name}, ${day(r.due ?? r.created)}`;
  if (keys.size)
    for (const r of db.selectDistinct({ key: shipped_answers.bid_key, buyer: shipped_answers.buyer, on: shipped_answers.shipped_on }).from(shipped_answers).where(inArray(shipped_answers.bid_key, [...keys])).all())
      out[bidValue(`${DOWNLOAD}${r.key}`)] ??= `${r.buyer}, ${day(r.on)}`;
  // Two bids to one buyer on one day would read alike, so each after the first gets a number.
  const seen = new Map<string, number>();
  for (const [value, name] of Object.entries(out).sort(([a], [b]) => a.localeCompare(b))) {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    if (n > 1) out[value] = `${name} (${n})`;
  }
  return out;
}
