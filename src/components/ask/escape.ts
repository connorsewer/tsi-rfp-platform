/** DESIGN.md Ask, Keys. Esc never throws away the person's words: with a draft of their own, it does nothing. A draft
 * that is only what Ask put there counts as untouched. */
export type EscapeAct = "stop" | "wide" | "dock" | "close" | null;

export function escapeDoes(now: { running: boolean; wide?: boolean; full: boolean; draft: string; untouched: readonly (string | null | undefined)[] }): EscapeAct {
  if (now.running) return "stop";
  if (now.wide) return "wide";
  if (now.full) return "dock";
  const draft = now.draft.trim();
  return draft === "" || now.untouched.some((u) => u != null && u.trim() === draft) ? "close" : null;
}
