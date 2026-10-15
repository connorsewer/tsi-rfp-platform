/** What the panel and the server agree on for "This was wrong": kept apart from `turn-flags.ts` so the panel never pulls the database into the page. */

/** The longest line a person may add to a flag. */
export const NOTE_MAX = 500;

export interface TurnFlag {
  note: string | null;
}
