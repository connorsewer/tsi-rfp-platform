import type { CardView } from "@/lib/actions/cards";

/** An always-human card can't be taken back by Undo this turn; an act changeable on its own page says so instead (D-451). */
export function cardUndoLine(card: Pick<CardView, "person" | "lasting" | "changeable">): string | null {
  const after = card.lasting ? ` ${card.lasting}` : "";
  if (card.person) return `${card.changeable ?? "Cannot be undone."} Stays when you undo this turn.${after}`;
  return card.lasting ? `${card.changeable ?? "Cannot be undone."} ${card.lasting}` : null;
}
