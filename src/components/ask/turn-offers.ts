import type { ShownTurn } from "./use-ask";

/** Copy depends on what the answer shows, so it stays with the row. */
export interface TurnOffers {
  /** A failed turn's edit is "Edit and retry" in its ending. */
  edits: boolean;
  /** Only on a turn that changed nothing and left no card, so asking again can never do a change twice. */
  again: boolean;
}

export function turnOffers(t: {
  status: ShownTurn["status"];
  readOnly: boolean;
  latest: boolean;
  idle: boolean;
  acted: boolean;
  card: boolean;
}): TurnOffers {
  const open = !t.readOnly && t.status !== "failed";
  return {
    edits: open && t.latest && t.idle,
    again: open && t.idle && !t.acted && !t.card && (t.status === "done" || t.status === "stopped"),
  };
}
