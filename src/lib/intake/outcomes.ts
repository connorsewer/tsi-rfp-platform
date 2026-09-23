/** Pure and client-safe: the intake page's outcome words (WO-UI-28). */

/** intake.md (WO-UI-28): the outcomes a person records here, in the page's order and words. Convert has its own sheet. */
export const INTAKE_OUTCOMES = [
  { value: "routed", label: "Route to an owner" },
  { value: "parked", label: "Park" },
  { value: "deleted_untracked", label: "Close, not tracked" },
  { value: "passed_before_zoho", label: "Close, passed before Zoho" },
] as const;
export const CLOSING_OUTCOMES: readonly string[] = ["deleted_untracked", "passed_before_zoho"];
export const outcomeLabel = (v: string | null) => INTAKE_OUTCOMES.find((o) => o.value === v)?.label ?? (v === "converted_to_rfp_opportunity" ? "Converted to an RFP" : v);

/** The classifier's recommended action as an outcome to mark "suggested", when one maps. */
export function suggestedOutcome(recommended_action: string | null): string | null {
  return recommended_action === "route" || recommended_action === "urgent_review" ? "routed" : recommended_action === "park" ? "parked" : recommended_action === "close" ? "deleted_untracked" : null;
}
