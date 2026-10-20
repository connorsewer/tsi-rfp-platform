/**
 * Nikki (20 Oct): a long answer opened from a search marks the words searched for, so the reader
 * finds them. The search itself stems (FTS5 porter), so a word marks wherever a form of it starts a
 * word: "certified" marks "certification" and "certify". Pure, so the preview, the entry page and the
 * tests share one rule.
 */

/** Joining words that would mark every line. */
const SKIP = new Set(["a", "an", "the", "of", "to", "and", "or", "for", "in", "on", "at", "by", "as", "is", "are", "be", "with", "not"]);

/** The common endings come off, so the start every form shares is what matches. */
const stem = (w: string) => {
  const s = w.replace(/(?:ations?|ions?|ing|ied|ies|ed|es|s|y)$/, "");
  return s.length >= 3 ? s : w;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((w) => escape(stem(w))).join("|")})[\\p{L}\\p{N}]*`, "giu");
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
