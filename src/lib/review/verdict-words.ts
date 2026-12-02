/** D-271. The words of an expert's verdict on a gate, shared by the link pages and the team's screens. */

export type VerdictWord = "meets" | "cannot" | "not_ours";

export const VERDICT_LABEL: Record<VerdictWord, string> = {
  meets: "We meet this",
  cannot: "We cannot meet this as written",
  not_ours: "This is not ours",
};

/** D-455: what a verdict that needs the expert's words says when they are missing; null when none are needed. */
export function wordsMissing(verdict: VerdictWord | null | undefined, words: string): string | null {
  if (words.trim()) return null;
  if (verdict === "cannot") return "Say in a line why TSI cannot meet it as written.";
  if (verdict === "not_ours") return "Say who should answer: a name or a team.";
  return null;
}

/** D-455: a "not ours" reply is routing for the team, never an answer: drafts, notes and the library leave it out. */
export const isAnswerWords = (verdict: string | null | undefined) => verdict !== "not_ours";

/** What a "We meet this" with no words of its own keeps as the expert's answer. */
export const MEETS_WORDS = "We meet this.";

/** The expert's own words beside a verdict: the stand-in for "no words" is not theirs to edit. */
export const ownWords = (answer: string | null | undefined, verdict: VerdictWord | null | undefined) => (verdict === "meets" && answer?.trim() === MEETS_WORDS ? "" : (answer ?? ""));

/** "Mike Morris", "Mike Morris and Lisa Reese", "Finance, Mike and Lisa": the experts' pass note and the Requirements page say who alike (D-448). */
export const joinNames = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
