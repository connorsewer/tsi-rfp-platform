import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { readScore } from "@/lib/ai-gateway/judge-read";
import { contentBody, type SearchHit } from "./search";
import { plainText } from "@/lib/text/rich";
import { bestPassage } from "@/lib/draft/sentences";

/**
 * Judge reranking (WO-retrieve item 9, plan §5d). One `judge` call carrying the
 * requirement plus the candidate answers as state, and one `score` question per
 * candidate — the gateway takes several questions per state, so 20 candidates
 * cost one call instead of twenty. Works with either judge adapter.
 *
 * The judge is advisory. If the gateway is missing, throws, or answers nothing,
 * the lexical order stands and `score` is null. Retrieval must not depend on it.
 */

export const SCORE_SCALE = {
  min: 1,
  max: 5,
  labels: [
    "does not address the requirement",
    "touches the topic but does not answer it",
    "partly answers it; needs substantial rewriting",
    "answers it; needs light editing",
    "answers it directly and completely",
  ],
} as const;

/**
 * D-077. What a person's approval is worth in the reranked order, on the judge's 1 to 5 scale: a
 * trusted answer that "answers it; needs light editing" (4) ties an unreviewed one read at 4.5.
 * An answer written for this very requirement (an expert's, or its approved answer, added from the
 * Inbox) gets the same again. The judge still reads the words only (audit A-09); the bonus is added
 * to its score here, and the stored score stays the judge's.
 */
export const TRUST_BONUS: Record<string, number> = { approved_trusted: 0.5, approved_with_conditions: 0.25 };
export const OWN_ANSWER_BONUS = 0.5;

/** Characters of each candidate answer shown to the judge. */
export const CANDIDATE_CHARS = 1200;

/**
 * AI plan phase 1. What the judge reads of a candidate: its title and, when the body is longer than
 * the budget, the window of the body that best matches the requirement instead of its opening. A
 * long answer whose relevant paragraph sits late used to be scored on its preamble.
 */
export function candidateText(title: string, body: string, requirement: string, size = CANDIDATE_CHARS): string {
  const room = Math.max(0, size - title.length - 1);
  if (body.length <= room) return `${title}\n${body}`;
  const passage = bestPassage(requirement, body, room);
  const text = passage.overlap > 0 ? passage.text : body.slice(0, room);
  return `${title}\n${passage.overlap > 0 && passage.start > 0 ? "…" : ""}${text}`.slice(0, size);
}

export interface RerankOptions {
  rfp_id: string | null;
  correlation_id: string;
  /** Needed to read candidate bodies; without it the judge sees titles and snippets only. */
  db?: Db;
  /** How many lexical hits to judge. The rest keep their lexical order. */
  topN?: number;
  /** D-077: entries written as an answer to this very requirement. */
  own?: Set<string>;
}

export interface RerankedHit extends SearchHit {
  /** 1-based position after reranking. */
  rank: number;
  /** Judge score on SCORE_SCALE, or null when the judge did not run. */
  score: number | null;
}

function lexicalOrder(hits: SearchHit[]): RerankedHit[] {
  return hits.map((h, i) => ({ ...h, rank: i + 1, score: null }));
}

export async function rerankWithJudge(
  gateway: Pick<AiGateway, "judge"> | undefined,
  requirementText: string,
  hits: SearchHit[],
  opts: RerankOptions,
): Promise<RerankedHit[]> {
  if (!gateway?.judge || hits.length === 0) return lexicalOrder(hits);
  const topN = opts.topN ?? 20;
  const judged = hits.slice(0, topN);
  const tail = hits.slice(topN);

  // Audit A-09: the judge reads only the requirement and each answer's text (its title is the
  // question it answers). Trust and use already weigh in the lexical blend and the tie-break
  // below; told them here too, a popular answer would count twice.
  const candidates = judged.map((h, i) => ({
    candidate: `c${i + 1}`,
    answer: candidateText(h.title, opts.db ? plainText(contentBody(opts.db, h.content_item_id)) : h.snippet, requirementText),
  }));
  const questions: JudgeQuestion[] = candidates.map((c) => ({
    kind: "score",
    id: c.candidate,
    question: `How well does library answer ${c.candidate} address the requirement?`,
    scale: { min: SCORE_SCALE.min, max: SCORE_SCALE.max, labels: [...SCORE_SCALE.labels] },
  }));

  let scores = new Map<string, number>();
  try {
    const result = await gateway.judge({ requirement: requirementText, candidates }, questions, {
      rfp_id: opts.rfp_id,
      correlation_id: opts.correlation_id,
      // The same question over the same candidates reads the same: a repeat (a page refresh, a redraft) costs nothing.
      cache: true,
      feature: "rerank",
    });
    scores = new Map(candidates.flatMap((c) => {
      const score = readScore(result, c.candidate);
      return score === null ? [] : [[c.candidate, score] as const];
    }));
  } catch {
    // Judge unavailable (no key, spend ceiling, provider error). Lexical order stands.
    return lexicalOrder(hits);
  }
  if (scores.size === 0) return lexicalOrder(hits);

  const trust = (h: SearchHit) => TRUST_BONUS[h.trust_status] ?? 0;
  const standing = (h: SearchHit) => trust(h) + (opts.own?.has(h.content_item_id) ? OWN_ANSWER_BONUS : 0);
  const scored = judged.map((h, i) => ({ ...h, score: scores.get(`c${i + 1}`) ?? null }));
  scored.sort((a, b) => {
    if (a.score === null || b.score === null) {
      if (a.score !== b.score) return a.score === null ? 1 : -1;
    } else {
      const key = b.score + standing(b) - (a.score + standing(a));
      if (key !== 0) return key;
    }
    // Ties: an approved answer, then the more used, then the better lexical match.
    return trust(b) - trust(a) || (b.usage_count ?? 0) - (a.usage_count ?? 0) || a.lexical_rank - b.lexical_rank;
  });
  return [...scored, ...tail.map((h) => ({ ...h, score: null }))].map((h, i) => ({ ...h, rank: i + 1 }));
}
