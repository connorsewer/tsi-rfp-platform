/**
 * RFC 9116's security.txt: where to report a problem with this site. SECURITY_CONTACT names
 * TSI's own address (a mailto: or https: link) once TSI security takes reports; until then, the
 * repository's private advisory form. Expires is always half a year out, so the file never lapses.
 */
import { DAY_MS } from "@/lib/time/day";
export const DEFAULT_SECURITY_CONTACT = "https://github.com/connorsewer/tsi-rfp-platform/security/advisories/new";
const HALF_YEAR_MS = 182 * 24 * 60 * 60_000;

export function securityTxt(now = new Date(), contact = process.env.SECURITY_CONTACT): string {
  const to = contact && /^(mailto:|https:\/\/)\S+$/.test(contact.trim()) ? contact.trim() : DEFAULT_SECURITY_CONTACT;
  const expires = new Date(Math.floor((now.getTime() + HALF_YEAR_MS) / DAY_MS) * DAY_MS).toISOString();
  return [`Contact: ${to}`, `Expires: ${expires}`, "Preferred-Languages: en", "Policy: https://github.com/connorsewer/tsi-rfp-platform/blob/main/SECURITY.md", ""].join("\n");
}
