import type { CardView } from "@/lib/actions/cards";

/**
 * The line under a waiting card about what stays once it is pressed. An always-human card cannot be taken back by
 * Undo this turn; an act a person can change again on its own page says that instead of "Cannot be undone" (D-451).
 */
export function cardUndoLine(card: Pick<CardView, "person" | "lasting" | "changeable">): string | null {
  const after = card.lasting ? ` ${card.lasting}` : "";
  if (card.person) return `${card.changeable ?? "Cannot be undone."} Stays when you undo this turn.${after}`;
  return card.lasting ? `${card.changeable ?? "Cannot be undone."} ${card.lasting}` : null;
}
