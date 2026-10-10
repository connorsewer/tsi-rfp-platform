/** The Insights views, shared by the page and its top-bar tabs. */
export const INSIGHTS_VIEWS = [
  { key: "leadership", label: "Leadership" },
  { key: "library", label: "Library" },
  { key: "team", label: "Team" },
  // D-191: the tables the person added from Ask; only while Ask's tables are on and they're signed in.
  { key: "mine", label: "Mine" },
] as const;
