import { clientKey } from "@/lib/write/last-time";

/**
 * AI plan 6.1: which past bids are like this one, in rules a person can check. No model and
 * no probability: a bid is similar when it went to the same buyer, sits in the same line of
 * business, or asked enough of the same questions. The same entity and the same RFP type only
 * move a similar bid up the list. Pure, so the tests read it directly. The one definition of
 * "like this": the decision package's similar bids (outcomes.ts `trackRecord`) and the
 * opportunity radar's fit line (radar/fit.ts) both read it.
 */

export interface BidProfile {
  issuer_name: string;
  line_of_business: string;
  entity: string | null;
  rfx_type: string | null;
}

export interface Similarity {
  similar: boolean;
  /** Higher is closer. Only orders the list; never shown as a number. */
  score: number;
  same_buyer: boolean;
  same_line: boolean;
  same_entity: boolean;
  same_type: boolean;
  /** This RFP's questions the other bid also asked, near word for word. */
  shared_questions: number;
}

/** A bid in another line counts when it asked at least this many of the same questions. */
export const SHARED_QUESTIONS_MIN = 5;
/** How close two questions' words must be to count as the same question (Jaccard). */
export const SAME_QUESTION = 0.5;

const STOP = new Set([
  "a", "an", "the", "of", "to", "and", "or", "for", "in", "on", "at", "by", "as", "from", "your", "you", "our", "we", "please", "provide", "describe",
  "explain", "any", "all", "is", "are", "be", "will", "with", "this", "that", "these", "those", "if", "how", "what", "which", "who", "do", "does", "can",
  "have", "has", "its", "their", "such", "including", "include", "e", "g", "i",
]);

/** The words of a question that carry its meaning. */
export function questionWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** How many of `mine` have a near match in `theirs`. Questions of fewer than three words don't count. */
export function sharedQuestions(mine: Set<string>[], theirs: Set<string>[]): number {
  const pool = theirs.filter((s) => s.size >= 3);
  if (!pool.length) return 0;
  let n = 0;
  for (const q of mine) {
    if (q.size < 3) continue;
    if (pool.some((t) => jaccard(q, t) >= SAME_QUESTION)) n += 1;
  }
  return n;
}

export function similarity(me: BidProfile, other: BidProfile, shared_questions: number): Similarity {
  const buyer = clientKey(me.issuer_name);
  const same_buyer = !!buyer && clientKey(other.issuer_name) === buyer;
  const same_line = me.line_of_business === other.line_of_business;
  const same_entity = !!me.entity && me.entity === other.entity;
  const same_type = !!me.rfx_type && me.rfx_type === other.rfx_type;
  const similar = same_buyer || same_line || shared_questions >= SHARED_QUESTIONS_MIN;
  const score = (same_buyer ? 4 : 0) + (same_line ? 2 : 0) + (same_entity ? 1 : 0) + (same_type ? 1 : 0) + Math.min(3, Math.floor(shared_questions / SHARED_QUESTIONS_MIN));
  return { similar, score, same_buyer, same_line, same_entity, same_type, shared_questions };
}
