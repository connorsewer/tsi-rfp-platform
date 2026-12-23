import { RUN_TOKEN } from "@/lib/text/rich";

/**
 * D-204: where a comment's words are in an answer's words now. A comment keeps the words it was
 * written on as they stood at one version; a page finds them again in the latest words, folded the
 * way `sameWordsKey` folds a Word trip (curly quotes, dashes, spacing, citation markers), so a
 * curled quote or a dash still finds its words. One hit marks those words, several take the one
 * nearest where they began, and none falls back to the whole answer. A thread is never dropped.
 */

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A citation marker in an answer's stored words, long form or the short form a Word copy carries. */
const MARKER = new RegExp(`\\[(?:${UUID}(?:\\s*[;,]\\s*${UUID})*|S\\d+(?:\\s*[;,]\\s*S\\d+)*)\\]`, "g");

/** One character as `sameWordsKey` reads it: quotes straight, dashes plain, any space one space. Rich-text marks read as nothing. */
function foldChar(c: string): string {
  if (/\s/.test(c)) return " ";
  if (c === "*") return "";
  const n = c.normalize("NFKC");
  return n.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–—―]/g, "-").toLowerCase();
}

/** The folded words, and for each folded character the offset in `text` it came from. */
function folded(text: string): { s: string; at: number[] } {
  const skip = new Set<number>();
  // D-653: a word style's marks read as nothing, as bold and italic do.
  for (const m of [...text.matchAll(MARKER), ...text.matchAll(RUN_TOKEN)]) for (let i = m.index!; i < m.index! + m[0].length; i++) skip.add(i);
  let s = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (skip.has(i)) continue;
    const f = foldChar(text[i]);
    for (const ch of f) {
      // Runs of space read as one, as `sameWordsKey` has them.
      if (ch === " " && (s.endsWith(" ") || s === "")) continue;
      s += ch;
      at.push(i);
    }
  }
  return { s, at };
}

/** The folded form of a quote, as it is matched. */
export const quoteKey = (quote: string) => folded(quote).s.trim();

export interface Found {
  start: number;
  end: number;
  /** The words as they stand in `text` now. */
  words: string;
}

/**
 * Where `quote` is in `text`: its offsets and the words there now, or null when it is gone. `near`
 * is where it began when it was written, to choose between several hits.
 */
export function findQuote(text: string, quote: string, near: number | null = null): Found | null {
  const needle = quoteKey(quote);
  if (needle.length < 2) return null;
  const hay = folded(text);
  const hits: number[] = [];
  for (let from = 0; ; ) {
    const i = hay.s.indexOf(needle, from);
    if (i < 0) break;
    hits.push(i);
    from = i + 1;
  }
  if (!hits.length) return null;
  const startOf = (i: number) => hay.at[i];
  const best = near === null ? hits[0] : hits.reduce((a, b) => (Math.abs(startOf(b) - near) < Math.abs(startOf(a) - near) ? b : a));
  const start = startOf(best);
  const end = hay.at[best + needle.length - 1] + 1;
  return { start, end, words: text.slice(start, end) };
}
