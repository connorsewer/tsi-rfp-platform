/** The RFP dates an addendum can move, in the words a sentence uses for each ("Move the … from"). D-259 added the pre-bid and answers dates. */
export const ADDENDUM_DATE_WORDS = {
  submission_deadline: "submission deadline",
  questions_deadline: "questions deadline",
  pre_bid_datetime: "pre-bid meeting",
  q_and_a_release_datetime: "date answers are posted",
} as const;
export const ADDENDUM_DATE_FIELDS = Object.keys(ADDENDUM_DATE_WORDS) as Array<keyof typeof ADDENDUM_DATE_WORDS>;
