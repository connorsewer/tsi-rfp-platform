import type { GovernanceFlag } from "@/lib/domain/schema";
import type { InboxCandidate } from "./inbox";

/**
 * D-566. Why a bulk Add leaves an answer for a person to look at first. Pure, so the page counts what Add will take
 * with the same rule the server holds to.
 */

/** The number a stored figure flag is about: its detail opens with it in quotes. */
export const mentionOf = (f: GovernanceFlag) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";

/** The claims a flag list names, as the refusal and the vouch say them. */
export const flagNames = (flags: readonly GovernanceFlag[]) => flags.map((f) => (f.kind === "number_check" ? `"${mentionOf(f)}"` : `"${f.claim_text}"`));

/**
 * Why an answer waits for a look before a bulk Add puts it in the library, or null when nothing holds it: a flagged
 * claim, the client's name, or a close entry nobody has read. `flags` are the claims still open in its words.
 */
export function holdOf(c: Pick<InboxCandidate, "flags" | "names_client" | "match">): string | null {
  if (c.flags.length) return `It says ${flagNames(c.flags).join(", ")}, which ${c.flags.length === 1 ? "is" : "are"} flagged.`;
  if (c.names_client) return `It names ${c.names_client}.`;
  if (c.match?.same === null) return `Nobody has read whether it is the same answer as "${c.match.title}".`;
  return null;
}
