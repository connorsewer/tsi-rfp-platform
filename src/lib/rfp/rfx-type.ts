import { RFX_TYPE, RFX_TYPE_ZOHO, type RfxType } from "@/lib/domain/enums";

/**
 * Set-aside M15: Zoho's RFP Type (D-041). Pure and client-safe. Zoho's words are the labels,
 * so the app and the Zoho record read the same ("Sources Sought", not "sources sought").
 */
export const rfxTypeLabel = (t: string | null | undefined): string | null => (t && t in RFX_TYPE_ZOHO ? RFX_TYPE_ZOHO[t as RfxType] : null);

/** Zoho's picklist text, or the app's own value, as a type; anything else is null. */
export function readRfxType(v: string | null | undefined): RfxType | null {
  const s = v?.trim().toLowerCase().replace(/\s+/g, "_");
  if (!s) return null;
  return (RFX_TYPE as readonly string[]).includes(s) ? (s as RfxType) : null;
}

/** The picker's options, in Zoho's order. */
export const RFX_TYPE_OPTIONS = (Object.keys(RFX_TYPE_ZOHO) as RfxType[]).map((value) => ({ value, label: RFX_TYPE_ZOHO[value] }));
