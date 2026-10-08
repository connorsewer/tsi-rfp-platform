/**
 * Pure and client-safe: the intake page's outcome words (WO-UI-28). Stored values keep "zoho"
 * (`passed_before_zoho`); the words a person reads say "the CRM" (D-135).
 */

/** intake.md (WO-UI-28): the outcomes that only record a decision, in the page's order and words. */
export const INTAKE_OUTCOMES = [
  { value: "routed", label: "Route to an owner" },
  { value: "parked", label: "Park" },
  { value: "deleted_untracked", label: "Close, not tracked" },
  { value: "passed_before_zoho", label: "Close, passed before the CRM" },
] as const;

/**
 * Audit I-02: the one list both Today and the Intake page offer. The last two act as well as
 * record: Convert creates an RFP, and Add to an RFP moves the files into one already on file.
 */
export const ROUTED_OUTCOME = "routed";
export const CONVERT_OUTCOME = "converted_to_rfp_opportunity";
export const ADD_TO_RFP_OUTCOME = "added_to_rfp";
export const INTAKE_DECISIONS = [
  { value: CONVERT_OUTCOME, label: "Convert to an RFP" },
  { value: ADD_TO_RFP_OUTCOME, label: "Add to an RFP on file" },
  ...INTAKE_OUTCOMES,
] as const;

export const CLOSING_OUTCOMES: readonly string[] = ["deleted_untracked", "passed_before_zoho"];

/** Backlog M19: what the two ways to close mean, said under the choices once one is picked. */
export const CLOSING_HELP: Record<string, string> = {
  deleted_untracked: "Not an opportunity: junk, or no fit for TSI.",
  passed_before_zoho: "A real bid TSI chose not to pursue, closed before it reached the CRM.",
};
export const outcomeLabel = (v: string | null) =>
  v === CONVERT_OUTCOME ? "Converted to an RFP" : v === ADD_TO_RFP_OUTCOME ? "Added to an RFP" : (INTAKE_OUTCOMES.find((o) => o.value === v)?.label ?? v);

/** The classifier's recommended action as an outcome to mark "suggested", when one maps. */
export function suggestedOutcome(recommended_action: string | null): string | null {
  return recommended_action === "create_rfp_record"
    ? CONVERT_OUTCOME
    : recommended_action === "route" || recommended_action === "urgent_review"
      ? "routed"
      : recommended_action === "park"
        ? "parked"
        : recommended_action === "close"
          ? "deleted_untracked"
          : null;
}

/** D-176: the "Someone not listed" choice in Who it goes to. */
export const NEW_PERSON = "__new_person";
