import { label } from "@/lib/rfp/labels";

/** `label()` turns `rfp_lead` into "Rfp lead"; these acronyms read right. */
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

/** D-650: with the team features off (`team` false) experts are off too, so a plan role for an expert is the writer's. */
export function roleLabel(role: string | null | undefined, team = true): string {
  if (!role) return "Unassigned";
  if (!team && role.startsWith("sme_")) return ROLE_OVERRIDES.proposal_writer;
  return ROLE_OVERRIDES[role] ?? label(role);
}
