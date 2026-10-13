/**
 * The words the Decide forms show, kept here so the always-human card that asks the same questions on Ask (WO-ask step 3)
 * reads them from the one place: the pursue decision's lanes, its revision's button, and what each support tier buys.
 * Nothing here reads the database, so the forms import it on the client.
 */

/**
 * The vault's three decision lanes, mapped to `decision_source`. `committee_decision`
 * stays in the enum for older rows but isn't offered: the vault names three lanes.
 */
export const LANES = [
  { value: "standard_owner_decision", label: "Decision owner", help: "The decision owner decides." },
  { value: "owner_pre_decided", label: "Owner decided earlier", help: "The owner already decided; you record it." },
  { value: "executive_override", label: "Executive override", help: "An executive decides over the lane." },
] as const;

/** D-091: the button of the form a super admin revises a recorded decision with. */
export const REVISED_ACT = "Record revised decision";

/** Backlog M19: what the picked tier buys, in one line (the full list is TIER_DELIVERABLES in lib/decide/tier.ts). */
export const TIER_SUMMARY: Record<string, string> = {
  white_glove: "A dedicated lead, a live kickoff, and custom strategy, research and design.",
  standard: "An assigned lead, a live kickoff, and standard strategy and templates.",
  automated: "An asynchronous kickoff, lead oversight only, and template design.",
};
