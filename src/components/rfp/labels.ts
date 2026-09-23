/** Sentence case from an enum value, with the few acronyms spelled the way people say them. */
const OVERRIDES: Record<string, string> = {
  final_qa: "Final QA",
  sme_input: "SME input",
  no_pursue_closed: "No pursue, closed",
  work_started_decision_pending: "Work started, decision pending",
  imported_unreviewed: "Not approved",
  approved_trusted: "Approved",
  approved_with_conditions: "Approved with conditions",
  white_glove: "White glove",
  usb: "USB",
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
  if (!value) return "—";
  if (OVERRIDES[value]) return OVERRIDES[value];
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
