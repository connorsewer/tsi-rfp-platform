import type { ShownTurn } from "./use-ask";

/**
 * ↑ in the composer brings back the person's earlier questions in this conversation, newest
 * first, as a terminal does; ↓ steps forward again, and past the newest gives back the draft there
 * was before ↑. A recalled question is only a draft: it never sends by itself, and it is not an edit
 * of its turn (Edit question is that). Recall never takes a key the caret needs: ↑ only from the
 * first line, ↓ only from the last, and only while the draft is empty or still exactly the question
 * recalled.
 */

export interface Recalled {
  /** Index into the questions, oldest first. */
  index: number;
  text: string;
  /** The draft there was before the first ↑. */
  before: string;
}

/**
 * The questions to step through, oldest first: what the conversation's turns asked, blanks dropped,
 * a question asked twice in a row kept once. Only turns: a message waiting as "Next" was never sent.
 */
export function askedBefore(turns: readonly Pick<ShownTurn, "question" | "turn_id" | "replaces_turn_id">[]): string[] {
  // An edited question's old wording isn't one to step back to: ↑ walks the questions as they stand.
  const replaced = new Set(turns.map((t) => t.replaces_turn_id).filter(Boolean));
  const out: string[] = [];
  for (const { question, turn_id } of turns) {
    const t = question.trim();
    if (t && !replaced.has(turn_id) && t !== out.at(-1)) out.push(t);
  }
  return out;
}

/** Whether the caret sits on the draft's first line (for ↑) or its last (for ↓), with nothing selected. */
export function caretAtEdge(draft: string, start: number, end: number, key: "up" | "down"): boolean {
  if (start !== end) return false;
  return key === "up" ? !draft.slice(0, start).includes("\n") : !draft.slice(end).includes("\n");
}

/** What ↑ or ↓ does to the draft; `undefined` when the key isn't recall's, so the caret moves as usual. */
export function recall(questions: readonly string[], at: Recalled | null, draft: string, key: "up" | "down"): { at: Recalled | null; draft: string } | undefined {
  const from = at !== null && draft === at.text ? at : null;
  if (!from && draft !== "") return undefined;
  if (key === "up") {
    const index = (from ? from.index : questions.length) - 1;
    if (index < 0) return undefined;
    return { at: { index, text: questions[index], before: from ? from.before : draft }, draft: questions[index] };
  }
  if (!from) return undefined;
  const index = from.index + 1;
  if (index < questions.length) return { at: { ...from, index, text: questions[index] }, draft: questions[index] };
  return { at: null, draft: from.before };
}

/**
 * What a key does in the composer once no menu has taken it: Tab takes the ghost's words, ↑ and ↓ are recall's, and
 * only Enter sends. Recall only puts a question in the draft: it never sends one by itself.
 */
export function composerKey(key: string, ghost: boolean): "ghost" | "recall" | "send" | null {
  if (key === "Tab" && ghost) return "ghost";
  if (key === "ArrowUp" || key === "ArrowDown") return "recall";
  return key === "Enter" ? "send" : null;
}
