/** Opens Ask from anywhere on a page. While Ask is off (lib/ask/flag.ts) nothing listens, so it does nothing. */
export const NEW_CONVERSATION = "new";
export const savedConversation = (id: string | null | undefined): string | null => (id && id !== NEW_CONVERSATION ? id : null);

export interface AskOpening {
  /** Left out, the shell reads it from the address. */
  rfp_id?: string;
  /** What Ask reads first. */
  view: string;
  selection?: string;
  question_ids?: string[];
  /** Never sent on its own: only `send` sends it. */
  prompt?: string;
  /** Today's Ask field: the prompt goes as their turn rather than waiting in the composer. */
  send?: true;
  items?: Pin[];
  /** Left out, Ask keeps the size it has. */
  size?: "dock" | "full";
}

/** The chip's name is never sent. */
export interface Pin {
  kind: "rfp" | "task" | "milestone" | "question" | "library" | "finding";
  id: string;
  rfp_id?: string;
  label: string;
}

export const OPEN_ASK = "tsi:ask";

export function openAsk(opening: AskOpening): void {
  window.dispatchEvent(new CustomEvent<AskOpening>(OPEN_ASK, { detail: opening }));
}

const sent = new WeakSet<AskOpening>();

/** Null when already sent: a panel that mounts again on it (Back, then Forward) must not send the press twice. */
export function toSend(opening: AskOpening | null): string | null {
  if (!opening?.send || !opening.prompt || sent.has(opening)) return null;
  sent.add(opening);
  return opening.prompt;
}
