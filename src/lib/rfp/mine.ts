/**
 * D-355 (rule 3, the late mark): one meaning of "the person's own" for an RFP, so the same lateness is blue on Today, in the
 * header and in the rail, or ink on all three. It is theirs when they are on its team (deal owner, RFP lead or a writer),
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
