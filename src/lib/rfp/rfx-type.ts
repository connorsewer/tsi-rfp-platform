import { RFX_TYPE, RFX_TYPE_CRM, type RfxType } from "@/lib/domain/enums";

/**
 * Set-aside M15: the CRM's RFP Type (D-041). Pure and client-safe. The CRM's words are the labels,
 * so the app and the CRM record read the same ("Sources Sought", not "sources sought").
 */
export const rfxTypeLabel = (t: string | null | undefined): string | null => (t && t in RFX_TYPE_CRM ? RFX_TYPE_CRM[t as RfxType] : null);

/** The CRM's picklist text, or the app's own value, as a type; anything else is null. */
export function readRfxType(v: string | null | undefined): RfxType | null {
  const s = v?.trim().toLowerCase().replace(/\s+/g, "_");
  if (!s) return null;
  return (RFX_TYPE as readonly string[]).includes(s) ? (s as RfxType) : null;
}

/** The picker's options, in the CRM's order. */
export const RFX_TYPE_OPTIONS = (Object.keys(RFX_TYPE_CRM) as RfxType[]).map((value) => ({ value, label: RFX_TYPE_CRM[value] }));
