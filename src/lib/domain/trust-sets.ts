/**
 * The trust statuses the app groups again and again, in one place. No database import, so client
 * components can use them too.
 */

/** Retired: set aside and never drafted from, searched or counted as in circulation. */
export const RETIRED_TRUST = ["archived", "superseded", "rejected"] as const;

/** Approved for drafting as is, or with its stated conditions. */
export const APPROVED_TRUST = ["approved_trusted", "approved_with_conditions"] as const;

export const isRetired = (status: string): boolean => (RETIRED_TRUST as readonly string[]).includes(status);
