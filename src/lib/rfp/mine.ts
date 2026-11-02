import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isMyMove, type Act } from "@/lib/today/acts";

/**
 * D-355 (rule 3, the late mark): one meaning of "the person's own" for an RFP, so the same lateness is blue on Today, in the
 * header and in the rail, or ink on all three, and the same on RFPs and Insights. It is theirs when they are on its team (deal owner, RFP lead or a writer),
 * or when an open act of theirs on it waits on them (it is in their Today queue, as Your next step says).
 */
export function isPersonsOwn(
  rfp: { opportunity_owner_id: string | null; rfp_lead_id: string | null; proposal_writer_ids: readonly string[] },
  ids: readonly string[],
  actWaitsOnThem: boolean,
): boolean {
  if (actWaitsOnThem) return true;
  return [rfp.opportunity_owner_id, rfp.rfp_lead_id, ...rfp.proposal_writer_ids].some((id) => !!id && ids.includes(id));
}

/** The RFPs that are the person's own by `isPersonsOwn`, for a list that marks lateness (Insights' due table). */
export function ownRfpIds(db: Db, ids: readonly string[], acts: readonly Act[]): Set<string> {
  const waiting = new Set(acts.filter((a) => a.rfpId && isMyMove(a)).map((a) => a.rfpId!));
  const rows = db
    .select({ rfp_id: rfp_opportunities.rfp_id, opportunity_owner_id: rfp_opportunities.opportunity_owner_id, rfp_lead_id: rfp_opportunities.rfp_lead_id, proposal_writer_ids: rfp_opportunities.proposal_writer_ids })
    .from(rfp_opportunities)
    .all();
  return new Set(rows.filter((r) => isPersonsOwn(r, ids, waiting.has(r.rfp_id))).map((r) => r.rfp_id));
}
