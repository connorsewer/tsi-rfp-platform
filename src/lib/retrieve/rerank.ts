import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { readNoul, readScore } from "@/lib/ai-gateway/judge-read";
import { contentBody, type SearchHit } from "./search";
import { plainText } from "@/lib/text/rich";
import { bestPassage } from "@/lib/draft/sentences";
import { sentBefore } from "@/lib/library/sent-before";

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
 * Inbox) gets the same again. The judge still reads the words only; the bonus is added
 * to its score here, and the stored score stays the judge's.
 */
const TRUST_BONUS: Record<string, number> = { approved_trusted: 0.5, approved_with_conditions: 0.25 };
/**
 * D-378: an unreviewed entry TSI sent with the same words in recent bids is worth less than any approval and more
 * than nothing. Never an approval. Only the judge's order carries it; when the judge does not run, the lexical order stands.
 */
const SENT_BEFORE_BONUS = 0.2;
const OWN_ANSWER_BONUS = 0.5;

/** Characters of each candidate answer shown to the judge. */
export const CANDIDATE_CHARS = 1200;

/**
 * What the judge reads of a candidate: its title and, when the body is longer than
 * the budget, the window of the body that best matches the requirement instead of its opening. A
 * long answer whose relevant paragraph sits late is not scored on its preamble.
 */
export function candidateText(title: string, body: string, requirement: string, size = CANDIDATE_CHARS): string {
  const room = Math.max(0, size - title.length - 1);
  if (body.length <= room) return `${title}\n${body}`;
  const passage = bestPassage(requirement, body, room);
  const text = passage.overlap > 0 ? passage.text : body.slice(0, room);
  return `${title}\n${passage.overlap > 0 && passage.start > 0 ? "…" : ""}${text}`.slice(0, size);
}

/**
 * D-153. How Jev reads the candidates (knowledge base plan step 2, after deep-recall):
 * - `scale`: one call, one 1 to 5 "how well does it address" score per candidate (the original).
 * - `answers`: one call, one yes/no per candidate on whether it states the answer, not just the topic.
 * - `each`: the same yes/no, one call per candidate with a longer window, so no candidate is read
 *   beside the others. Costs one Jev read per candidate against the daily read cap.
 * `answers` and `each` report P(yes) mapped onto the 1 to 5 scale (1 + 4p) so every reader of `score`
 * keeps working. RERANK_MODE switches; the retrieval test (scripts/eval-retrieval.ts --rerank) picks.
 */
export type RerankMode = "scale" | "answers" | "each";
export const RERANK_MODES: readonly RerankMode[] = ["scale", "answers", "each"];
const DEFAULT_RERANK_MODE: RerankMode = "scale";

export function rerankMode(): RerankMode {
  const m = process.env.RERANK_MODE as RerankMode | undefined;
  return m && RERANK_MODES.includes(m) ? m : DEFAULT_RERANK_MODE;
}

/** Characters of each candidate shown when Jev reads it alone (`each`). */
const EACH_CHARS = 3000;
/** Jev reads in flight at once in `each` mode. */
const EACH_CONCURRENCY = 8;

/** The answerability question: does the text carry the answer, wholly or in substantial part. */
function answersQuestion(subject: string): string {
  return `Does ${subject} state facts that answer the requirement, wholly or in substantial part? Yes only if the answer itself is written in it. No if it only discusses the same topic.`;
}

/** P(yes) on the 1 to 5 scale. */
export const probabilityToScore = (p: number) => SCORE_SCALE.min + (SCORE_SCALE.max - SCORE_SCALE.min) * p;

export interface RerankOptions {
  rfp_id: string | null;
  correlation_id: string;
  /** Needed to read candidate bodies; without it the judge sees titles and snippets only. */
  db?: Db;
  /** How many lexical hits to judge. The rest keep their lexical order. */
  topN?: number;
  /** D-077: entries written as an answer to this very requirement. */
  own?: Set<string>;
  /** D-378: Sent before, read once for a run of many reranks (a library check); otherwise read for these candidates. */
  sentBefore?: ReadonlyMap<string, unknown>;
  mode?: RerankMode;
}

export interface RerankedHit extends SearchHit {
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

  // The judge reads only the requirement and each answer's text (its title is the
  // question it answers). Trust and use already weigh in the lexical blend and the tie-break
  // below; told them here too, a popular answer would count twice.
  const mode = opts.mode ?? rerankMode();
  const body = (h: SearchHit) => (opts.db ? plainText(contentBody(opts.db, h.content_item_id)) : h.snippet);
  let scores: Map<string, number>;
  try {
    scores = mode === "each"
      ? await judgeEach(gateway, requirementText, judged.map((h) => candidateText(h.title, body(h), requirementText, EACH_CHARS)), opts)
      : await judgeTogether(gateway, requirementText, judged.map((h) => candidateText(h.title, body(h), requirementText)), mode, opts);
  } catch {
    // Judge unavailable (no key, spend ceiling, provider error). Lexical order stands.
    return lexicalOrder(hits);
  }
  if (scores.size === 0) return lexicalOrder(hits);

  const proven: ReadonlyMap<string, unknown> = opts.sentBefore ?? (opts.db ? sentBefore(opts.db, { ids: judged.map((h) => h.content_item_id) }) : new Map());
  const trust = (h: SearchHit) => TRUST_BONUS[h.trust_status] ?? (proven.has(h.content_item_id) ? SENT_BEFORE_BONUS : 0);
  const standing = (h: SearchHit) => trust(h) + (opts.own?.has(h.content_item_id) ? OWN_ANSWER_BONUS : 0);
  const scored = judged.map((h, i) => ({ ...h, score: scores.get(`c${i + 1}`) ?? null }));
  scored.sort((a, b) => {
    if (a.score === null || b.score === null) {
      if (a.score !== b.score) return a.score === null ? 1 : -1;
    } else {
      const key = b.score + standing(b) - (a.score + standing(a));
      if (key !== 0) return key;
    }
    // Ties: an approved answer, then one sent before (D-378), then the more used, then the better lexical match.
    return trust(b) - trust(a) || (b.usage_count ?? 0) - (a.usage_count ?? 0) || a.lexical_rank - b.lexical_rank;
  });
  return [...scored, ...tail.map((h) => ({ ...h, score: null }))].map((h, i) => ({ ...h, rank: i + 1 }));
}

type JudgeGateway = Pick<AiGateway, "judge">;

/** `scale` and `answers`: every candidate in one call. Keys are c1..cN. */
async function judgeTogether(gateway: JudgeGateway, requirement: string, texts: string[], mode: "scale" | "answers", opts: RerankOptions): Promise<Map<string, number>> {
  const candidates = texts.map((answer, i) => ({ candidate: `c${i + 1}`, answer }));
  const questions: JudgeQuestion[] = candidates.map((c) =>
    mode === "answers"
      ? { kind: "noul", id: c.candidate, question: answersQuestion(`library answer ${c.candidate}`) }
      : {
          kind: "score",
          id: c.candidate,
          question: `How well does library answer ${c.candidate} address the requirement?`,
          scale: { min: SCORE_SCALE.min, max: SCORE_SCALE.max, labels: [...SCORE_SCALE.labels] },
        },
  );
  const result = await gateway.judge({ requirement, candidates }, questions, {
    rfp_id: opts.rfp_id,
    correlation_id: opts.correlation_id,
    // The same question over the same candidates reads the same: a repeat (a page refresh, a redraft) costs nothing.
    cache: true,
    feature: "rerank",
  });
  return new Map(candidates.flatMap((c) => {
    const read = mode === "answers" ? readNoul(result, c.candidate) : readScore(result, c.candidate);
    if (read === null) return [];
    return [[c.candidate, mode === "answers" ? probabilityToScore(read) : read] as const];
  }));
}

/** `each`: one call per candidate. A candidate whose read fails is left unscored; if every read fails, the caller keeps the word order. */
async function judgeEach(gateway: JudgeGateway, requirement: string, texts: string[], opts: RerankOptions): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  const question: JudgeQuestion = { kind: "noul", id: "answers", question: answersQuestion("the library answer") };
  let next = 0;
  let failures = 0;
  let lastError: unknown;
  await Promise.all(
    Array.from({ length: Math.min(EACH_CONCURRENCY, texts.length) }, async () => {
      while (next < texts.length) {
        const i = next++;
        try {
          const result = await gateway.judge({ requirement, answer: texts[i] }, [question], {
            rfp_id: opts.rfp_id,
            correlation_id: opts.correlation_id,
            cache: true,
            feature: "rerank",
          });
          const p = readNoul(result, "answers");
          if (p !== null) scores.set(`c${i + 1}`, probabilityToScore(p));
        } catch (err) {
          failures++;
          lastError = err;
        }
      }
    }),
  );
  if (failures === texts.length) throw lastError;
  return scores;
}
