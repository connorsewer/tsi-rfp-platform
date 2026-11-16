import { and } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { outcome_records, rfp_opportunities } from "@/lib/domain/schema";
import { latestOutcomes } from "@/lib/outcomes/signals";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { AWAITING_STATES } from "@/lib/rfp/lifecycle";
import { readInstant } from "@/lib/time/zone";
import { notPractice } from "@/lib/tour/practice-scope";
import { DAY_MS } from "@/lib/time/day";

/**
 * A bid sent this many days ago with no result is a gap, not a wait (D-326). The funnel's "over 90 days",
 * Leadership's win rate tile and Data to fix all read the line from here.
 */
export const NO_RESULT_AFTER_DAYS = 90;

type Sent = Pick<typeof rfp_opportunities.$inferSelect, "rfp_id" | "lifecycle_state" | "submission_deadline" | "submission_timezone">;
type Outcome = typeof outcome_records.$inferSelect;

/** Sent and still waiting, with a deadline more than NO_RESULT_AFTER_DAYS ago. */
export function sentLongAgo(r: Sent, now: Date): boolean {
  if (!AWAITING_STATES.has(r.lifecycle_state)) return false;
  // A deadline with no zone reads as Eastern (D-164), as Leadership reads it.
  const due = readInstant(r.submission_deadline, r.submission_timezone);
  return !!due && due.getTime() < now.getTime() - NO_RESULT_AFTER_DAYS * DAY_MS;
}

/** Sent long ago and no won, lost or other result recorded. */
export function hasNoResult(r: Sent, latest: Map<string, Outcome>, now: Date): boolean {
  if (!sentLongAgo(r, now)) return false;
  const o = latest.get(r.rfp_id);
  return !o || !o.final_outcome || o.final_outcome === "unknown";
}

/** How many bids Data to fix lists under "Bids sent with no result", without building the rest of the page. */
export function noResultCount(db: Db, now = new Date(), ids: Set<string> | null = null): number {
  const rfps = db
    .select({ rfp_id: rfp_opportunities.rfp_id, lifecycle_state: rfp_opportunities.lifecycle_state, submission_deadline: rfp_opportunities.submission_deadline, submission_timezone: rfp_opportunities.submission_timezone })
    .from(rfp_opportunities)
    .where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all();
  const latest = latestOutcomes(db);
  // D-327: Insights' Company filter; Period does not apply (the gap is as of today).
  return rfps.filter((r) => (!ids || ids.has(r.rfp_id)) && hasNoResult(r, latest, now)).length;
}
