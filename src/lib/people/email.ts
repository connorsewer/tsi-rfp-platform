/**
 * How two email addresses are compared: spaces at the ends and letter case aside, so "Joana.Silva@TSI.com "
 * and "joana.silva@tsi.com" are one person. The stored text stays as it was typed; only comparisons use the
 * key. The database reads the same key through `email_key()` (`emailIs`), so a lookup in SQL and one in code
 * never disagree: SQLite's own lower() changes only the letters A to Z.
 *
 * No imports, so a client component can compare addresses too.
 */
export type EmailKey = string & { readonly __brand: "EmailKey" };

export const emailKey = (email: string): EmailKey => email.trim().toLowerCase() as EmailKey;

/** The key, or null for no address (blank counts as none). */
export const emailKeyOrNull = (email: string | null | undefined): EmailKey | null => (email?.trim() ? emailKey(email) : null);

/** Whether two addresses are one. Two missing addresses are not the same address. */
export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = emailKeyOrNull(a);
  return !!key && key === emailKeyOrNull(b);
}
