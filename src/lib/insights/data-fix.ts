import { and } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { countedOutcomes, latestOutcomes } from "@/lib/outcomes/signals";
import { peopleNames } from "@/lib/people/roster";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { isLive } from "@/lib/rfp/lifecycle";
import { pastDeadline } from "@/lib/rfp/past-deadline";
import { rfpShortName } from "@/lib/rfp/short-name";
import { calendarDaysBetween, readInstant, zoneOr } from "@/lib/time/zone";
import { notPractice } from "@/lib/tour/practice-scope";
import { hasNoResult, NO_RESULT_AFTER_DAYS } from "./no-result";

/**
 * Insights › Data to fix (D-326). The records that make a number on Insights wrong or leave it out:
 * a bid sent long ago with no result, a result the CRM does not match, an open RFP past its deadline,
 * a live RFP with no writer or no estimated value. Each row links to the page where a person fixes it;
 * nothing here writes.
 */

export { NO_RESULT_AFTER_DAYS };

/** The server actions behind the links, as ACTION_GATES names them. */
const GATES = {
  outcome: "app/rfps/[rfp_id]/submission/actions.ts submitOutcome",
  pastDeadline: "app/work/actions.ts settlePastDeadlineAction",
  details: "app/work/actions.ts saveRfpDetails",
} as const;

export type FixKey = "no_result" | "crm_differs" | "past_deadline" | "no_writer" | "no_value";

export interface FixRow {
  rfp_id: string;
  rfp: string;
  /** The submission deadline, as stored. */
  due: string | null;
  /** The zone the deadline is read in; null is Eastern. */
  due_zone: string | null;
  /** Calendar days since the deadline, in the RFP's zone; null when there is none or it is still ahead. */
  days_past: number | null;
  /** The deal owner's name. */
  owner: string | null;
  href: string;
}

export interface FixGroup {
  key: FixKey;
  title: string;
  /** Which number on Insights this gap bends, in one plain sentence. */
  why: string;
  /** The words on each row's link. */
  act: string;
  /** Who can do the act behind the link: recording a result is a writer's, the rest a super admin's (D-088, D-111). */
  who: "writer" | "super_admin";
  /** The server action behind the link, so the "Only … can" line comes from its gate. */
  gate: typeof GATES[keyof typeof GATES];
  /** The act in words that follow "can", for that line. */
  fix: string;
  rows: FixRow[];
}

export interface DataToFix {
  groups: FixGroup[];
  total: number;
}

export function dataToFix(db: Db, now = new Date()): DataToFix {
  const rfps = db.select().from(rfp_opportunities).where(and(notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id))).all();
  // The win rate counts duplicates' results too, so this card reads them as well and its count matches the tile.
  const withDuplicates = db.select().from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all();
  const names = peopleNames(db);
  const latest = latestOutcomes(db);
  const counted = countedOutcomes(db);

  const row = (r: (typeof rfps)[number], href: string): FixRow => {
    const at = readInstant(r.submission_deadline, r.submission_timezone);
    return {
      rfp_id: r.rfp_id,
      rfp: rfpShortName(r),
      due: r.submission_deadline,
      due_zone: r.submission_timezone,
      days_past: !at || at.getTime() > now.getTime() ? null : calendarDaysBetween(at, now, zoneOr(r.submission_timezone)),
      owner: r.opportunity_owner_id ? (names.get(r.opportunity_owner_id) ?? r.opportunity_owner_id) : null,
      href,
    };
  };
  const result = (id: string) => `/rfps/${id}/submission/debrief#d-outcome`;
  const details = (id: string) => `/rfps/${id}/overview?details=true`;

  const noResult = rfps.filter((r) => hasNoResult(r, latest, now));
  // A won or lost result that does not count yet: the CRM has none, or a different one (winRate's "unsettled").
  const crmDiffers = withDuplicates.filter((r) => {
    const o = latest.get(r.rfp_id);
    return (o?.final_outcome === "won" || o?.final_outcome === "lost") && !counted.has(r.rfp_id);
  });
  const late = rfps.filter((r) => pastDeadline(r, now));
  const live = rfps.filter((r) => isLive(r.lifecycle_state));

  const byDue = (a: FixRow, b: FixRow) => (a.due ?? "~").localeCompare(b.due ?? "~");
  const groups: FixGroup[] = [
    {
      key: "no_result",
      title: "Bids sent with no result",
      why: `Sent more than ${NO_RESULT_AFTER_DAYS} days ago. The win rate leaves out a bid until it has a result.`,
      act: "Record the result",
      who: "writer",
      gate: GATES.outcome,
      fix: "record a result",
      rows: noResult.map((r) => row(r, result(r.rfp_id))).sort(byDue),
    },
    {
      key: "crm_differs",
      title: "Results the CRM does not match",
      why: "Signet records a win or a loss, but the CRM has no result or a different one. The win rate counts a bid only when both agree.",
      act: "Open the result",
      who: "writer",
      gate: GATES.outcome,
      fix: "change a result",
      rows: crmDiffers.map((r) => row(r, result(r.rfp_id))).sort(byDue),
    },
    {
      key: "past_deadline",
      title: "Late RFPs that are still open",
      why: "The deadline passed, and the RFP is still open. The live count and the due list still show it.",
      act: "Did this go out?",
      who: "super_admin",
      gate: GATES.pastDeadline,
      fix: "say whether an RFP went out",
      rows: late.map((r) => row(r, `/rfps/${r.rfp_id}/submission`)).sort(byDue),
    },
    {
      key: "no_writer",
      title: "Live RFPs with no writer",
      why: "Bids by analyst on Team does not count these.",
      act: "Name a writer",
      who: "super_admin",
      gate: GATES.details,
      fix: "name a writer",
      rows: live.filter((r) => r.proposal_writer_ids.length === 0 && !r.rfp_lead_id).map((r) => row(r, details(r.rfp_id))).sort(byDue),
    },
    {
      key: "no_value",
      title: "Live RFPs with no estimated value",
      why: "The estimated value on Leadership leaves these out.",
      act: "Add the value",
      who: "super_admin",
      gate: GATES.details,
      fix: "add the value",
      rows: live.filter((r) => typeof r.estimated_total_value_usd !== "number").map((r) => row(r, details(r.rfp_id))).sort(byDue),
    },
  ];
  return { groups, total: groups.reduce((n, g) => n + g.rows.length, 0) };
}
