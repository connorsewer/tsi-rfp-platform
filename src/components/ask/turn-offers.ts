import type { ShownTurn } from "./use-ask";

/** What the row under a finished turn offers. Copy depends on what the answer shows, so it stays with the row. */
export interface TurnOffers {
  /** Edit question: the latest settled turn's, while Signet is idle. A failed turn's edit is "Edit and retry" in its ending. */
  edits: boolean;
  /** Ask again: only on a turn that changed nothing and left no card, so asking again can never do a change twice. */
  again: boolean;
}

export function turnOffers(t: {
  status: ShownTurn["status"];
  /** A teammate's shared conversation, where only Copy is the reader's. */
  readOnly: boolean;
  latest: boolean;
  idle: boolean;
  /** The turn changed something, or proposed new words. */
  acted: boolean;
  /** The answer shows a card. */
  card: boolean;
}): TurnOffers {
  const open = !t.readOnly && t.status !== "failed";
  return {
    edits: open && t.latest && t.idle,
    again: open && t.idle && !t.acted && !t.card && (t.status === "done" || t.status === "stopped"),
  };
}
