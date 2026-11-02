/** D-088's three answers to "Did this go out?". Pure, so the Today form can import it. */
export const PAST_DEADLINE_CHOICES = {
  sent: "It went out",
  withdrawn: "We withdrew",
  no_bid: "We did not bid",
} as const;
export type PastDeadlineChoice = keyof typeof PAST_DEADLINE_CHOICES;

/** What each answer does, said under the choices once one is picked: Today's form and Ask's always-human card. */
export const PAST_DEADLINE_HINTS: Record<PastDeadlineChoice, string> = {
  sent: "It waits for the outcome. Record won or lost from Debrief.",
  withdrawn: "Closed as withdrawn. Reopen undoes it.",
  no_bid: "Closed as not bid. Reopen undoes it.",
};
