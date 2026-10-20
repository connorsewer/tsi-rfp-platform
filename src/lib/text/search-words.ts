/**
 * Nikki (20 Oct): a long answer opened from a search marks the words searched for, so the reader
 * finds them. The search itself stems (FTS5 porter), so a word marks wherever a form of it starts a
 * word: "certified" marks "certification" and "certify". Pure, so the preview, the entry page and the
 * tests share one rule.
 */

/** Joining words that would mark every line. */
const SKIP = new Set(["a", "an", "the", "of", "to", "and", "or", "for", "in", "on", "at", "by", "as", "is", "are", "be", "with", "not"]);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The start every form of a word shares, as a pattern. The common endings come off; a final y or
 * ies stays a y-or-i, so "policy" marks "policies" but never "police", and a bare s comes off only
 * after another letter than s, so "pass" never marks "past".
 */
const stem = (w: string) => {
  const y = /^(.{3,}?)(?:ies|ied|y)$/.exec(w);
  if (y) return `${escape(y[1])}[yi]`;
  const s = w.replace(/(?:ations?|ions?|ing|ed|es|(?<=[^s])s)$/, "");
  return escape(s.length >= 3 ? s : w);
};

/** The words of a search box's text worth marking, longest first, or none. */
export function searchWords(q: string | null | undefined): string[] {
  if (!q) return [];
  const words = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}'&-]+/u)
    .map((w) => w.replace(/^['&-]+|['&-]+$/g, ""))
    .filter((w) => w.length >= 2 && !SKIP.has(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

/** One pattern for every word: a form of it at a word's start, through the rest of that word. */
export function searchPattern(words: readonly string[]): RegExp | null {
  if (!words.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map(stem).join("|")})[\\p{L}\\p{N}]*`, "giu");
}

/** The text cut into plain runs and marked runs, in order; odd places are marks. */
export function splitMarks(text: string, pattern: RegExp | null): string[] {
  if (!pattern || !text) return [text];
  const out: string[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    out.push(text.slice(last, m.index), m[0]);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}
