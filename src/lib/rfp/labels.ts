/** Sentence case from an enum value, with the few acronyms spelled the way people say them. */
const OVERRIDES: Record<string, string> = {
  final_qa: "Final QA",
  sme_input: "Expert input",
  lead_in: "Lead-in",
  no_pursue_closed: "Not pursued, closed",
  // Pursuit decisions, in plain words.
  no_pursue: "Do not pursue",
  conditional_pursue: "Pursue with conditions",
  needs_diligence: "Needs more diligence",
  park_pending_information: "Wait until information arrives",
  parked_pending_information: "Waiting until information arrives",
  // How an intake arrived: one set of words on every screen.
  shared_mailbox: "Shared RFP mailbox",
  direct_employee_email: "Emailed to someone at TSI",
  portal_notification: "Portal notice",
  sales_forward: "Forwarded by sales",
  executive_forward: "Forwarded by an executive",
  aggregator_email: "Bid aggregator email",
  client_or_prospect_direct: "Straight from the client or prospect",
  manual_upload: "Uploaded by hand",
  work_started_decision_pending: "Work started, decision pending",
  // Check kinds, in the words a reviewer uses.
  d3_certification: "Certification",
  number_check: "Number",
  citation_check: "Sentence check",
  promise_expansion: "Promise",
  trust_status: "Source review",
  restricted_source: "Restricted source",
  // The trust words match the chip everywhere (TRUST_ENCODING).
  imported_unreviewed: "Unreviewed",
  review_needed: "In review",
  approved_trusted: "Approved",
  approved_with_conditions: "Approved with conditions",
  white_glove: "White glove",
  // Library entry types, in the words a writer uses.
  atomic_answer: "Short answer",
  past_response_example: "Past response",
  usb: "USB",
  tsi_prior_response: "TSI prior response",
  // Proof of receipt, in the team's words rather than the vault's.
  portal_screen: "Portal confirmation page",
  portal_email: "Portal confirmation email",
  read_receipt: "Email read receipt",
  return_acknowledgement: "Client acknowledgement",
  shipping_tracking: "Courier tracking",
  manual_attestation: "Our own attestation",
  // D-314: the gate and requirement category HR gates go under (Nikki, 27 Oct). Routes to Human resources.
  staffing: "HR and staffing",
  HCRCM: "Healthcare RCM",
  CXBPO: "CX/BPO",
  DEBTNEXT: "DebtNext",
  LOAN_SERVICING: "Loan servicing",
  TSI_CANADA: "TSI Canada",
  VETVANTAGE: "VetVantage",
  ARM: "ARM",
  OTHER: "Other",
  openai: "OpenAI",
  anthropic: "Anthropic",
  azure: "Azure OpenAI",
  google: "Google",
  "llm-fallback": "LLM fallback (estimated)",
  typesafe: "TypeSafe (calibrated)",
};

export function label(value: string | null | undefined): string {
  // DESIGN.md Voice: empty is blank or "None", never an em dash.
  if (!value) return "None";
  if (OVERRIDES[value]) return OVERRIDES[value];
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `label` inside a sentence: lower case, but an acronym such as HR or QA keeps its capitals. */
export function lowerLabel(value: string | null | undefined): string {
  return label(value).replace(/\S+/g, (w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase()));
}
