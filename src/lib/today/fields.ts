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
  q_and_a_release_datetime: "Answers posted",
  pre_bid_datetime: "Pre-bid meeting",
  award_expected_datetime: "Award expected",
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
  background: "Why they are buying",
  service_volumes: "Volumes",
  evaluation_criteria: "Evaluation criteria",
  buyer_contact_name: "Buyer's contact",
  buyer_contact_title: "Buyer contact's title",
  buyer_address: "Buyer's address",
  buyer_city: "Buyer's city, state and ZIP",
  executive_summary: "Executive summary",
};

/** Dates the plan is built on. A missing one is a deadline risk, not just a gap. */
export const CRITICAL_FIELDS = new Set(["questions_deadline", "submission_deadline", "submission_timezone"]);

/** D-382. Whether a person may say the RFP does not state a field: any field but the dates the plan is built on. */
export const mayBeNotStated = (field_name: string): boolean => !CRITICAL_FIELDS.has(field_name);

/** What a refused "not stated" says, on every path that refuses one. */
export const NOT_STATED_REFUSAL = "The plan is built on this date or time zone, so it needs a value. Ask the buyer if the RFP does not give one.";
export const NOT_STATED_CONFIRMED = "A person confirmed a value for this field. Change the value instead.";

/**
 * D-259. The buyer's dates Plan lists as Key dates. One the read found counts only once a person
 * confirms it (Today reminds of the first three then), so until then it is asked for with the open fields.
 */
export const KEY_DATE_FIELDS: readonly string[] = ["questions_deadline", "pre_bid_datetime", "q_and_a_release_datetime", "award_expected_datetime"];

/** A key date the read found that isn't on the RFP yet: the column is named as the field is. */
export function dateToConfirm(field: { field_name: string; status: string }, rfp: object): boolean {
  return field.status === "found" && KEY_DATE_FIELDS.includes(field.field_name) && !(rfp as Record<string, unknown>)[field.field_name];
}

export function fieldLabel(name: string): string {
  if (FIELD_LABEL[name]) return FIELD_LABEL[name];
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
