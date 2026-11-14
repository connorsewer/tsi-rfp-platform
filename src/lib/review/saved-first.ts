import type { Db } from "@/lib/domain/db";
import { currentResponse, type SavedFirst } from "@/lib/domain/latest-version";

/**
 * D-430. What the page shows when a save is refused because someone saved first: who and which version, and that
 * version's words, so the page can show what it changed against the one the person opened (`lib/write/saved-first-parts.ts`)
 * without sending the page again and losing the person's own words.
 */
export interface SavedFirstView extends SavedFirst {
  words: string;
}

export function savedFirstView(db: Db, first: SavedFirst, requirement_id: string): SavedFirstView {
  return { ...first, words: currentResponse(db, requirement_id)?.response_text ?? "" };
}
