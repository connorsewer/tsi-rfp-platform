/** D-088's three answers to "Did this go out?". Pure, so the Today form can import it. */
export const PAST_DEADLINE_CHOICES = {
  sent: "It went out",
  withdrawn: "We withdrew",
  no_bid: "We didn't bid",
} as const;
export type PastDeadlineChoice = keyof typeof PAST_DEADLINE_CHOICES;
