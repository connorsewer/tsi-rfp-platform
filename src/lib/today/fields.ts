/**
 * Plain names for extracted field names (task-schemas.ts METADATA_FIELDS), and
 * which of them are dates the schedule hangs on. Shared by the Today queue and
 * the confirm-fields batch form.
 */
export const FIELD_LABEL: Record<string, string> = {
  issuer_name: "Issuer",
  rfp_name: "RFP name",
  solicitation_number: "Solicitation number",
  release_datetime: "Release date",
  questions_deadline: "Questions deadline",
  q_and_a_release_datetime: "Q&A release",
  pre_bid_datetime: "Pre-bid meeting",
  submission_deadline: "Submission deadline",
  submission_timezone: "Submission timezone",
  submission_method: "Submission method",
  contract_term: "Contract term",
  page_limit: "Page limit",
  format_constraints: "Format constraints",
  required_artifacts: "Forms and exhibits",
  line_of_business: "Line of business",
  service_scope: "Service scope",
  estimated_value: "Estimated value",
  insurance_minimums: "Insurance minimums",
  required_certifications: "Required certifications",
  incumbent: "Current provider",
  objectives: "Buyer's objectives",
  background: "Why they're buying",
  service_volumes: "Volumes",
  evaluation_criteria: "Evaluation criteria",
  buyer_contact_name: "Buyer's contact",
  buyer_contact_title: "Buyer contact's title",
  buyer_address: "Buyer's address",
  buyer_city: "Buyer's city, state and ZIP",
};

/** Dates the plan is built on. A missing one is a deadline risk, not just a gap. */
export const CRITICAL_FIELDS = new Set(["questions_deadline", "submission_deadline", "submission_timezone"]);

export function fieldLabel(name: string): string {
  if (FIELD_LABEL[name]) return FIELD_LABEL[name];
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
