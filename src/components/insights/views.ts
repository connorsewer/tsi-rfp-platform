export const INSIGHTS_VIEWS = [
  { key: "leadership", label: "Leadership" },
  { key: "library", label: "Library" },
  { key: "team", label: "Team" },
  // D-326: the records that make a number here wrong or leave it out.
  { key: "fix", label: "Data to fix" },
  // D-191: the tables the person added from Ask; only while Ask's tables are on and they're signed in.
  { key: "mine", label: "Mine" },
] as const;
