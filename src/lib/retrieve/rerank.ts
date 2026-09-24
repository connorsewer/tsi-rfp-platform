import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { readScore } from "@/lib/ai-gateway/judge-read";
import { contentBody, type SearchHit } from "./search";
import { plainText } from "@/lib/text/rich";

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

/** Characters of each candidate answer shown to the judge. */
const CANDIDATE_CHARS = 1200;

export interface RerankOptions {
  rfp_id: string | null;
  correlation_id: string;
  /** Needed to read candidate bodies; without it the judge sees titles and snippets only. */
  db?: Db;
  /** How many lexical hits to judge. The rest keep their lexical order. */
  topN?: number;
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
    answer: `${h.title}\n${opts.db ? plainText(contentBody(opts.db, h.content_item_id)) : h.snippet}`.slice(0, CANDIDATE_CHARS),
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

  const scored = judged.map((h, i) => ({ ...h, score: scores.get(`c${i + 1}`) ?? null }));
  scored.sort((a, b) => {
    if (a.score !== b.score) {
      if (a.score === null) return 1;
      if (b.score === null) return -1;
      return b.score - a.score;
    }
    const usage = (b.usage_count ?? 0) - (a.usage_count ?? 0);
    return usage !== 0 ? usage : a.lexical_rank - b.lexical_rank;
  });
  return [...scored, ...tail.map((h) => ({ ...h, score: null }))].map((h, i) => ({ ...h, rank: i + 1 }));
}
