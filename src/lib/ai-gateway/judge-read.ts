import type { JudgeAnswer } from "./contracts";

/**
 * Audit A-07. Reading one answer out of a judge result, typed, in one place. Each returns null
 * when the judge gave no answer of that kind for the id, which callers treat as "no read".
 */

type Answers = { answers: JudgeAnswer[] } | JudgeAnswer[];
const list = (r: Answers) => (Array.isArray(r) ? r : r.answers);

/** A yes/no read: the probability of yes. */
export function readNoul(r: Answers, id: string): number | null {
  const a = list(r).find((x) => x.id === id);
  return a?.kind === "noul" ? a.probability : null;
}

/** A choice read: the option picked, its probability, every option's, and TypeSafe's confidence when it gave one. */
export function readChoice(r: Answers, id: string): { choice: string; probability: number; probabilities: Record<string, number>; confidence?: number } | null {
  const a = list(r).find((x) => x.id === id);
  return a?.kind === "choice" ? { choice: a.choice, probability: a.probabilities[a.choice] ?? 0, probabilities: a.probabilities, ...(a.confidence === undefined ? {} : { confidence: a.confidence }) } : null;
}

/** A score read on the question's own scale. */
export function readScore(r: Answers, id: string): number | null {
  const a = list(r).find((x) => x.id === id);
  return a?.kind === "score" ? a.score : null;
}

/**
 * An advisory read: when the judge is unavailable the caller carries on without it. The judge
 * has already logged the failure in `ai_runs` (audit A-04), so nothing is lost by returning null.
 */
export async function advisory<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}
