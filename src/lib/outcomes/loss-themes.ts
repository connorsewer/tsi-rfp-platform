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

export const LOSS_THEME_ORDER: LossTheme[] = ["price", "incumbent", "experience", "compliance", "approach", "other"];

/** "Price, Incumbent. Their rate was 2 points lower." */
export function reasonWithThemes(themes: LossTheme[], note: string): string {
  const words = LOSS_THEME_ORDER.filter((t) => themes.includes(t)).map((t) => LOSS_THEME_LABEL[t]);
  return [words.join(", "), note.trim()].filter(Boolean).join(". ");
}
