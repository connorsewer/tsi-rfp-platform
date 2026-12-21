import { RFX_TYPE, RFX_TYPE_CRM, type RfxType } from "@/lib/domain/enums";

/**
 * The CRM's RFP Type (D-041). Pure and client-safe. The CRM's words are the labels,
 * so the app and the CRM record read the same ("Sources Sought", not "sources sought").
 */
export const rfxTypeLabel = (t: string | null | undefined): string | null => (t && t in RFX_TYPE_CRM ? RFX_TYPE_CRM[t as RfxType] : null);

/** The CRM's picklist text, or the app's own value, as a type; anything else is null. */
export function readRfxType(v: string | null | undefined): RfxType | null {
  const s = v?.trim().toLowerCase().replace(/\s+/g, "_");
  if (!s) return null;
  return (RFX_TYPE as readonly string[]).includes(s) ? (s as RfxType) : null;
}

/** D-583. Each type's full name in plain words, under its short form in an open picker: not every reader knows RFQ or ITN. */
export const RFX_TYPE_NAME: Record<RfxType, string> = {
  ifb: "Invitation for bid",
  itb: "Invitation to bid",
  itn: "Invitation to negotiate",
  rfi: "Request for information",
  rfp: "Request for proposal",
  csp: "Competitive sealed proposal",
  rfq: "Request for quotation",
  sources_sought: "A notice that asks what vendors can do",
  other: "Any other kind of request",
};

/**
 * D-583. The word the CRM's RFP Type picklist takes for a type: its own word, and Other for CSP, which the
 * picklist lacks (read 30 Nov). The CRM create and the CRM preview both say it, so they never disagree.
 */
export const crmRfxWord = (t: string | null | undefined): string | null => (t === "csp" ? RFX_TYPE_CRM.other : rfxTypeLabel(t));

/** The picker's options, in the CRM's order, each with its full name. */
export const RFX_TYPE_OPTIONS = (Object.keys(RFX_TYPE_CRM) as RfxType[]).map((value) => ({ value, label: RFX_TYPE_CRM[value], hint: RFX_TYPE_NAME[value] }));

/** D-241, D-583. What the template's "RFP No." says for the RFP's type: "RFQ No.", "ITB No."; "Solicitation No." for a type with no short form. */
export function solicitationWord(rfx: string | null | undefined): string {
  if (!rfx || rfx === "rfp") return "RFP";
  return ["rfi", "rfq", "ifb", "itb", "itn", "csp"].includes(rfx) ? rfx.toUpperCase() : "Solicitation";
}
