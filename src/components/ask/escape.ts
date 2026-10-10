/**
 * DESIGN.md Ask, Keys: Esc stops a running turn; then puts away a block opened wide (R9);
 * at full size it goes back to the panel; and when nothing runs in the panel it closes Ask, with
 * focus going back to what opened it (the shell does that). It never throws away words the person wrote: with a draft of their own, Esc does nothing.
 * A draft that is only what Ask put there (an opening prompt, the question being edited) counts as
 * untouched.
 */
export type EscapeAct = "stop" | "wide" | "dock" | "close" | null;

export function escapeDoes(now: { running: boolean; wide?: boolean; full: boolean; draft: string; untouched: readonly (string | null | undefined)[] }): EscapeAct {
  if (now.running) return "stop";
  if (now.wide) return "wide";
  if (now.full) return "dock";
  const draft = now.draft.trim();
  return draft === "" || now.untouched.some((u) => u != null && u.trim() === draft) ? "close" : null;
}
