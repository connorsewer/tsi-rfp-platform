import { instantMs } from "@/lib/time/zone";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isLive } from "@/lib/rfp/lifecycle";
import { rfpShortName } from "@/lib/rfp/short-name";
import { asViewer, dueOf, isMyMove, type Act, type ActGroup, type Viewer } from "@/lib/today/acts";
import { hiddenPractice } from "@/lib/tour/practice-scope";
import { isPersonsOwn } from "@/lib/rfp/mine";

/**
 * Sidebar v2 (docs/ui/pages/shell.md, Rail rows). "Your RFPs": the live RFPs that are this
 * person's (they lead it, own it, write on it, or have an open act of theirs on it), sorted by
 * what needs them. A super admin (a keeper) oversees every bid, so theirs is every live RFP.
 * Links only: no counts, stages or badges.
 */
export interface RailRfp {
  id: string;
  /** rfpShortName, as Today's rows say it; the whole name where that one is cut, so the rail clips it and its title shows it all. */
  name: string;
  /** The deadline in Today's due words; null with no deadline. */
  due: string | null;
  /** D-332: the deadline has gone by; the rail draws the late mark as the one word "Late" (its words say the days). */
  late: boolean;
  /** D-355: the person's own by `isPersonsOwn`, so a late mark here is blue as it is on Today and in the header. */
  mine: boolean;
  /** Something here is the person's to do now (an overdue or due-today act of theirs): the rail's one dot. */
  waiting: boolean;
}

export const RAIL_RFPS = 5;

/** The rank of an RFP's earliest act of the person's. `waiting` acts wait on someone else and don't count. */
const RANK: Partial<Record<ActGroup, number>> = { overdue: 0, due_today: 1, this_week: 2, later: 3, anytime: 4 };
const NO_ACT = 5;

/** `acts` is the person's Today list (`railActs`, or the request's own). */
export function railRfps(db: Db, who: string | Viewer, acts: Act[], now: Date = new Date()): RailRfp[] {
  const viewer = asViewer(who);
  const isMe = (id: string | null | undefined) => !!id && viewer.ids.includes(id);
  // D-132: a person's own practice RFP shows to them while they're working it; nobody else's ever does.
  const hidden = hiddenPractice(db, viewer.ids);
  const rank = new Map<string, number>();
  const dueNow = new Set<string>();
  for (const a of acts) {
    if (!isMyMove(a) || !a.rfpId) continue;
    rank.set(a.rfpId, Math.min(rank.get(a.rfpId) ?? NO_ACT, RANK[a.group] ?? NO_ACT));
    if (a.dueNow) dueNow.add(a.rfpId);
  }
  const rows = db
    .select()
    .from(rfp_opportunities)
    .all()
    // The RFPs count's own live rule (D-088): a sent, closed or duplicate bid leaves the rail.
    .filter((r) => isLive(r.lifecycle_state) && !hidden.has(r.rfp_id))
    .filter((r) => viewer.keeper || rank.has(r.rfp_id) || isMe(r.rfp_lead_id) || isMe(r.opportunity_owner_id) || r.proposal_writer_ids.some(isMe))
    .map((r) => ({ r, name: wholeWhenCut(r), rank: rank.get(r.rfp_id) ?? NO_ACT, at: r.submission_deadline ? instantMs(r.submission_deadline, r.submission_timezone) : Infinity }));
  rows.sort((a, b) => a.rank - b.rank || a.at - b.at || a.name.localeCompare(b.name));
  return rows.slice(0, RAIL_RFPS).map(({ r, name }) => ({ id: r.rfp_id, name, ...dueOf(r.submission_deadline, now), mine: isPersonsOwn(r, viewer.ids, rank.has(r.rfp_id)), waiting: dueNow.has(r.rfp_id) }));
}

function wholeWhenCut(r: { rfp_name: string; issuer_name: string; solicitation_number: string | null }): string {
  const short = rfpShortName(r);
  return short.endsWith("…") ? r.rfp_name : short;
}
