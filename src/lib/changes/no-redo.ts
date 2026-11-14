import type { ChangeSource } from "./proposed";

/** The page a moved-on card sends the person to; the card links these words (D-422). */
export const ANSWERS_PAGE = "Draft › Answers";

/**
 * D-422. Why a moved-on rewrite cannot be redone from its card, or null for one that can. Only a chat rewrite's reason is the
 * person's own ask; a drafting-notes rewrite's reason is the app's sentence and a consistency edit's is the model's, so
 * neither is ever handed back to the drafter as what the writer asks: the person runs that pass again.
 */
export function noRedo(source: ChangeSource): string | null {
  if (source === "chat") return null;
  if (source === "notes") return `Reject this one. Then go to ${ANSWERS_PAGE} and apply the drafting notes again.`;
  if (source === "best_guess") return `Go to ${ANSWERS_PAGE} and press Write it again under the answer.`;
  if (source === "consistency") return `Reject this one. Then go to ${ANSWERS_PAGE} and press Make answers agree again.`;
  return "This change cannot be redone. Reject it.";
}
