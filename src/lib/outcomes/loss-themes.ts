import type { LossTheme } from "./lessons";

/**
 * Client-safe words for the loss themes in lessons.ts (LOSS_THEMES). The outcome form offers
 * them as a pick and writes the picked words into the reason, where lossThemes() reads them
 * back, so each word must match its own theme's pattern (loss-themes.test.ts holds that).
 */
export const LOSS_THEME_LABEL: Record<LossTheme, string> = {
  price: "Price",
  incumbent: "Incumbent",
  experience: "Experience",
  compliance: "Non-compliance",
  approach: "Approach",
  other: "Other",
};

/** The themes inside a sentence ("lost on price"): the similar-bids list and the radar's fit line say them the same way. */
export const LOSS_THEME_WORDS: Record<LossTheme, string> = {
  price: "price",
  incumbent: "the incumbent",
  experience: "experience or references",
  compliance: "compliance",
  approach: "the approach",
  other: "other reasons",
};

/**
 * Which results count, in words. The similar-bids list and the radar's fit line both say it;
 * the rule itself is `countedOutcomes` in outcomes.ts (D-109). Client-safe, like the words above.
 */
export const COUNTED_OUTCOMES = "Only wins and losses the app and the CRM agree on count, from Debrief or the CRM import.";

export const LOSS_THEME_ORDER: LossTheme[] = ["price", "incumbent", "experience", "compliance", "approach", "other"];

/** "Price, Incumbent. Their rate was 2 points lower." */
export function reasonWithThemes(themes: LossTheme[], note: string): string {
  const words = LOSS_THEME_ORDER.filter((t) => themes.includes(t)).map((t) => LOSS_THEME_LABEL[t]);
  return [words.join(", "), note.trim()].filter(Boolean).join(". ");
}
