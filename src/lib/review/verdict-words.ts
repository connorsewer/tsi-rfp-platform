/** D-271. The words of an expert's verdict on a gate, shared by the link pages and the team's screens. */

export type VerdictWord = "meets" | "cannot";

export const VERDICT_LABEL: Record<VerdictWord, string> = {
  meets: "We meet this",
  cannot: "We cannot meet this as written",
};

/** What a "We meet this" with no words of its own keeps as the expert's answer. */
export const MEETS_WORDS = "We meet this.";

/** The expert's own words beside a verdict: the stand-in for "no words" is not theirs to edit. */
export const ownWords = (answer: string | null | undefined, verdict: VerdictWord | null | undefined) => (verdict === "meets" && answer?.trim() === MEETS_WORDS ? "" : (answer ?? ""));
