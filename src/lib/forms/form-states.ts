/**
 * D-412. A form's states on the work list, in the order its rows read: the ones needing someone first,
 * In the bid last. Pure, so the page and the list's code share one order.
 */
export type FormState = "copy_back" | "late" | "with" | "not_sent" | "in_bid";
export const STATE_ORDER: Record<FormState, number> = { copy_back: 0, late: 1, with: 2, not_sent: 3, in_bid: 4 };
