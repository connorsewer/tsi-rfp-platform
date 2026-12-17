/** D-643. The trust a person records in the same press as Add: words TSI sent are approved as sent, the rest unreviewed. */

export const ADD_TRUST = ["approve_as_sent", "unreviewed"] as const;
export type AddTrust = (typeof ADD_TRUST)[number];

/** D-380's condition, the one wording for every approval made at Add. */
export const asSentCondition = (buyer: string, sent_label: string) => `Approved as sent to ${buyer}, ${sent_label}.`;

/** "Nov 4, 2026": the day as it was given, never moved by a clock. */
export const sentLabel = (sent_on: string) => new Date(`${sent_on.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export const CHANGED_AFTER_SENT = "changed after it was sent";

export const ONLY_A_PERSON_APPROVES = "Only a person approves words for the library, with Add on the page. Add them without trust instead.";

export const sameWords = (text: string) => text.replace(/\s+/g, " ").trim();
