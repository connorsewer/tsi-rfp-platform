import { createHash } from "node:crypto";

/**
 * D-593. "Signet suggests, a person confirms" for a value the buyer reads in a cell (a sheet mark now; a field or a cost
 * later). A suggestion is kept beside the value, never as it, with the hash of what it was read from. When that hash no
 * longer matches, the suggestion is old: it shows as old and Use this is refused. Pure, so each caller's key and parts
 * decide what "the same words" means for that value.
 */
export interface Suggestion {
  hash: string;
  ai_run_id: string;
  at: string;
}

/** The words collapsed the way a reader sees them: one space between words, no case difference. */
export function sameWords(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
}

/** One hash for a value's key and the parts it was read from, in order. */
export function suggestionHash(key: string, parts: string[]): string {
  return createHash("sha256").update([key, ...parts].join("\u0000")).digest("hex").slice(0, 32);
}

/** Whether the suggestion was read from what is there now. */
export function isCurrent(s: Pick<Suggestion, "hash"> | null | undefined, hash: string): boolean {
  return !!s && s.hash === hash;
}

/** Whether a quote the AI gave is the source's own words (spacing, quote marks and case aside). An empty quote is not. */
export function quoteIn(quote: string, source: string): boolean {
  const q = sameWords(quote).replace(/^["']+|["'.]+$/g, "");
  return q.length > 0 && sameWords(source).includes(q);
}
