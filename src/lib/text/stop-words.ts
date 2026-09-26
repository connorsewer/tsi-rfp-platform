/**
 * Words dropped before two questions are compared, so "Is this the same question?" reads the same
 * in Write's "last time" (write/last-time.ts) and in similar past bids (outcomes/similar.ts).
 */
export const QUESTION_STOP_WORDS: ReadonlySet<string> = new Set([
  "a", "an", "the", "of", "to", "and", "or", "for", "in", "on", "at", "by", "as", "from", "your", "you", "our", "we", "please", "provide", "describe",
  "explain", "any", "all", "is", "are", "be", "will", "with", "this", "that", "these", "those", "if", "how", "what", "which", "who", "do", "does", "can",
  "have", "has", "its", "their", "such", "including", "include", "e", "g", "i",
]);
