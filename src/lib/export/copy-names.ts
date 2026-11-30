/**
 * The two Word copies Signet makes for the team, named once (DESIGN rule 7: one name per act). Submit › Export,
 * the header's Export menu, Ask's word-copy view and Help read these, so the names never drift. Neither copy is
 * the file the buyer gets: that is the branded proposal and the buyer's own files (app-map item 20).
 */
export const REVIEW_COPY = {
  name: "Review copy",
  /** The header's Export menu names the file's format beside the name, since the menu mixes files and pages. */
  menu: "Review copy (Word)",
  /** D-565: every answer with words, approved or not, each marked, with sources and checks. */
  line: "Every answer, approved or not, with sources and checks.",
  download: "Download the review copy",
} as const;

export const WORKING_COPY = {
  name: "Working copy",
  menu: "Working copy (Word)",
  download: "Download the working copy",
} as const;

/** The card that holds both copies on Submit › Export. */
export const TEAM_CARD = "For the team";
