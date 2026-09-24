/** D-069. The library read's levels and their words, with no database imports, so pages can read them. */

export const COVERAGE_LEVELS = ["approved", "unreviewed_only", "partial", "none"] as const;
export type CoverageLevel = (typeof COVERAGE_LEVELS)[number];

export const COVERAGE_WORDS: Record<CoverageLevel, string> = {
  approved: "An approved answer",
  unreviewed_only: "Only unreviewed answers",
  partial: "Partly answered",
  none: "Nothing in the library",
};
