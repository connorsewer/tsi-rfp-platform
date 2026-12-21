/** Words the Decide forms and Ask's cards share. No database reads, so the forms import it on the client. */

/** `committee_decision` stays in the enum for older rows but is not offered. */
export const LANES = [
  { value: "standard_owner_decision", label: "Decision owner", help: "The decision owner decides." },
  { value: "owner_pre_decided", label: "Owner decided earlier", help: "The owner already decided; you record it." },
  { value: "executive_override", label: "Executive override", help: "An executive decides over the lane." },
] as const;

/** D-091 */
export const REVISED_ACT = "Record revised decision";

/** The full list is TIER_DELIVERABLES in tier.ts. */
export const TIER_SUMMARY: Record<string, string> = {
  white_glove: "A dedicated lead, a live kickoff, and custom strategy, research and design.",
  standard: "An assigned lead, a live kickoff, and standard strategy and templates.",
  automated: "An asynchronous kickoff, lead oversight only, and template design.",
};
