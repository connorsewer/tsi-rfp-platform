/**
 * The words for an owner suggestion (D-042, and D-226's lead from the RFP), kept free of the
 * database so the entry page's picker and the Owners page can say them too.
 */

import { topicLabel } from "./labels";

/** A map row with no subject area names the bare topic key; say it as the topic's name. */
export const subjectWords = (s: string) => (/^[a-z_]+$/.test(s) ? topicLabel(s) : s);

export interface SuggestionBasis {
  basis: "subject" | "topic" | "rfp";
  subject: string;
  rfp?: { name: string; how: "answered" | "approved" };
}

/** The reason an assignment from a suggestion goes on the record with. */
export function suggestionReason(s: SuggestionBasis): string {
  return s.basis === "rfp" && s.rfp ? `Suggested from ${s.rfp.name}: they ${s.rfp.how} it there and own ${subjectWords(s.subject)} on the expert map` : `Suggested from the expert map: ${s.subject}`;
}

/** Why this person, after their name: "who answered it in SGI RFP 26-26". Null for a suggestion from the map alone. */
export function rfpLead(s: Pick<SuggestionBasis, "basis" | "rfp">): string | null {
  return s.basis === "rfp" && s.rfp ? `who ${s.rfp.how} it in ${s.rfp.name}` : null;
}

/** The reason on the record when the Undo on a "Make … owner" toast takes the suggestion back. */
export const UNDO_REASON = "Undid the suggested owner";
