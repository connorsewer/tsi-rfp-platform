import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { ai_runs, content_items, requirements } from "@/lib/domain/schema";
import { blanksOf, blankQuestion } from "@/lib/draft/blanks";
import { guessBlanks, strictGuess, waitingGuess } from "@/lib/draft/best-guess";
import { isOneClient } from "@/lib/library/one-client-read";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-423. What Answers shows of a best guess that waits for a person: the words it adds, each blank's
 * question, and a likely value only where an approved, TSI-wide library entry states one. A likely
 * value sits beside its blank and is never chosen for the person.
 */
export interface GuessBlank {
  question: string;
  likely: { value: string; from: string; dated: string | null } | null;
}

export interface GuessView {
  change_id: string;
  base_version: number;
  /** The answer moved on since the guess was written: Keep is refused, and the guess can be written again. */
  stale: boolean;
  /** The answer the guess was written on, which Keep keeps above the guess's words. */
  base_text: string;
  /** The words the guess adds after the answer as it was. */
  words: string;
  blanks: GuessBlank[];
}

const APPROVED = new Set(["approved_trusted", "approved_with_conditions"]);
const YEAR_MS = 365 * DAY_MS;

/** The guess's own words: what follows the answer it was written on. */
export function addedWords(base: string, proposed: string): string {
  const b = base.trimEnd();
  return b && proposed.startsWith(b) ? proposed.slice(b.length).trim() : proposed.trim();
}

export function guessView(db: Db, requirement_id: string, latestVersion: number | null, now: Date = new Date()): GuessView | null {
  const g = waitingGuess(db, requirement_id);
  if (!g) return null;
  const words = addedWords(g.base_text, g.proposed_text);
  const run = g.ai_run_id ? db.select({ output: ai_runs.output }).from(ai_runs).where(eq(ai_runs.ai_run_id, g.ai_run_id)).get() : undefined;
  const question = db.select({ category: requirements.category, requirement_text: requirements.requirement_text }).from(requirements).where(eq(requirements.requirement_id, requirement_id)).get();
  const fromRun = guessBlanks(run?.output, !question || strictGuess(question));
  const ids = [...new Set(fromRun.flatMap((b) => (b.likely ? [b.likely.source_id] : [])))];
  const entries = new Map(
    (ids.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, ids)).all() : []).map((e) => [e.content_item_id, e] as const),
  );
  const likelyFor = (question: string): GuessBlank["likely"] => {
    const hit = fromRun.find((b) => b.question.trim() === question)?.likely;
    const e = hit ? entries.get(hit.source_id) : undefined;
    if (!hit || !e || !APPROVED.has(e.trust_status) || isOneClient(e.metadata, e.content_hash)) return null;
    // The value must be the entry's own words, so nothing reaches the person that no source states.
    if (!e.content_text_or_reference.toLowerCase().includes(hit.value.trim().toLowerCase())) return null;
    const at = e.last_reviewed_at ?? e.created_at ?? null;
    const old = at && now.getTime() - Date.parse(at) > YEAR_MS;
    return { value: hit.value.trim(), from: e.title, dated: old ? at.slice(0, 10) : null };
  };
  return {
    change_id: g.proposed_change_id,
    base_version: g.base_version,
    stale: g.base_version !== (latestVersion ?? 0),
    base_text: g.base_text,
    words,
    blanks: blanksOf(words).map((b) => {
      const question = blankQuestion(b);
      return { question, likely: likelyFor(question) };
    }),
  };
}

/** A version a kept best guess wrote, or one edited from it: its open parts are its blanks, marked in its words. */
export function fromGuess(db: Db, ai_run_id: string | null): boolean {
  if (!ai_run_id) return false;
  return db.select({ task: ai_runs.task_id }).from(ai_runs).where(eq(ai_runs.ai_run_id, ai_run_id)).get()?.task === "AI-TASK-047";
}
