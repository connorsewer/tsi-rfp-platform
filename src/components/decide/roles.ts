import { label } from "@/components/rfp/labels";

/**
 * Owner roles the plan assigns, spelled the way the team says them. `label()` in
 * `components/rfp/labels.ts` is the shared sentence-case helper and turns
 * `rfp_lead` into "Rfp lead"; these acronyms belong in its OVERRIDES map, but
 * that file is outside this module's lane, so the plan page maps them here and
 * the addition is reported to the coordinator.
 */
const ROLE_OVERRIDES: Record<string, string> = {
  rfp_lead: "RFP lead",
  sme_infosec: "InfoSec expert",
  sme_legal: "Legal expert",
  sme_pricing: "Pricing expert",
  sme_compliance: "Compliance expert",
  sme_operations: "Operations expert",
  sme_technology: "Technology expert",
  proposal_writer: "Proposal writer",
  executive_sponsor: "Executive sponsor",
};

export function roleLabel(role: string | null | undefined): string {
  if (!role) return "Unassigned";
  return ROLE_OVERRIDES[role] ?? label(role);
}
