/**
 * Pairing a bid's questions with the pieces of a file that went out, by the words they share. One rule for the
 * measures (D-595's final survival) and the Library's finals (library/final-pairs.ts), so neither depends on the other.
 */

/** Words as a multiset: lowercase runs of letters and digits. */
export function words(text: string): Map<string, number> {
  const bag = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) bag.set(w, (bag.get(w) ?? 0) + 1);
  return bag;
}

/** A question's words and its sent piece's question must share this much (of the larger bag) to read as one question. */
export const SAME_QUESTION_SHARE = 0.6;

/**
 * How much two question texts share, as a share of the larger one's words, so a one-word piece never reads as the same
 * question as a long one that contains it. 0 when either has none.
 */
export function questionOverlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  let shared = 0;
  let nx = 0;
  let ny = 0;
  for (const [w, n] of x) {
    nx += n;
    shared += Math.min(n, y.get(w) ?? 0);
  }
  for (const n of y.values()) ny += n;
  return nx && ny ? shared / Math.max(nx, ny) : 0;
}

/**
 * Each question paired with at most one sent piece, and each piece with at most one question: the one whose words it
 * shares most, at SAME_QUESTION_SHARE or more, best pairs first so a close match is never taken by a looser one. The
 * one pairing rule for a final against a bid's questions.
 */
export function pairByQuestion(questions: ReadonlyArray<{ id: string; text: string }>, pieces: ReadonlyArray<{ id: string; text: string }>): Array<{ question: string; piece: string; score: number }> {
  const pairs: Array<{ question: string; piece: string; score: number }> = [];
  for (const q of questions) {
    for (const p of pieces) {
      const score = questionOverlap(q.text, p.text);
      if (score >= SAME_QUESTION_SHARE) pairs.push({ question: q.id, piece: p.id, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedQ = new Set<string>();
  const usedP = new Set<string>();
  const out: Array<{ question: string; piece: string; score: number }> = [];
  for (const { question, piece, score } of pairs) {
    if (usedQ.has(question) || usedP.has(piece)) continue;
    usedQ.add(question);
    usedP.add(piece);
    out.push({ question, piece, score });
  }
  return out;
}
