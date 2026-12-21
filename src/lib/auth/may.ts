import type { Role } from "./accounts";

/**
 * D-536. The one answer to "may this person do this": every check of a role against an act asks here.
 * Anyone who can write edits (facts, Library entries, RFP details), with Undo and their name on the
 * record. An act is a super admin's only for a reason `ADMIN_ONLY` (`lib/shell/action-gates.ts`) names:
 * it cannot be undone, it is what TSI vouches for, it is always human, or it runs people or the platform.
 */

/**
 * Who an act is for: anyone who edits, or a super admin alone. D-554: `keeper` is any signed-in person,
 * viewers included, and only for who writes or is the expert on an item and how often it is checked
 * (`action-gates.test.ts` keeps it to those acts). Every change keeps the person's name and an Undo.
 */
export type Who = "keeper" | "writer" | "super_admin";

/** Whether this role edits. A viewer sees everything and changes nothing. */
export const mayEdit = (role: Role): boolean => role === "writer" || role === "super_admin";

/** Whether this role runs what `ADMIN_ONLY` keeps for super admins. */
export const mayAdminister = (role: Role): boolean => role === "super_admin";

/** Whether this role may run an act defined for `who`. */
export const mayRun = (who: Who, role: Role): boolean => (who === "keeper" ? true : who === "super_admin" ? mayAdminister(role) : mayEdit(role));
