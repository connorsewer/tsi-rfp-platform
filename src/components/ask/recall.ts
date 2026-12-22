import type { ShownTurn } from "./use-ask";

/** ↑ and ↓ recall earlier questions, as a terminal does. A recalled question is only a draft, never an edit of its turn.
 * Recall never takes a key the caret needs: ↑ only from the first line, ↓ only from the last. */

export interface Recalled {
  index: number;
  text: string;
  before: string;
}

/** Blanks dropped, repeats kept once. Only turns: a message waiting as "Next" was never sent. */
export function askedBefore(turns: readonly Pick<ShownTurn, "question" | "turn_id" | "replaces_turn_id">[]): string[] {
  const replaced = new Set(turns.map((t) => t.replaces_turn_id).filter(Boolean));
  const out: string[] = [];
  for (const { question, turn_id } of turns) {
    const t = question.trim();
    if (t && !replaced.has(turn_id) && t !== out.at(-1)) out.push(t);
  }
  return out;
}

export function caretAtEdge(draft: string, start: number, end: number, key: "up" | "down"): boolean {
  if (start !== end) return false;
  return key === "up" ? !draft.slice(0, start).includes("\n") : !draft.slice(end).includes("\n");
}

/** `undefined` when the key isn't recall's, so the caret moves as usual. */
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

/** Only Enter sends; recall never sends by itself. */
export function composerKey(key: string, ghost: boolean): "ghost" | "recall" | "send" | null {
  if (key === "Tab" && ghost) return "ghost";
  if (key === "ArrowUp" || key === "ArrowDown") return "recall";
  return key === "Enter" ? "send" : null;
}
