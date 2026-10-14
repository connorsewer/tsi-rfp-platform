/**
 * Opens Ask in the dock from anywhere on a page, such as Writer's selection
 * toolbar: the shell listens, opens the Ask tab and carries the opening into the conversation as
 * its context. While Ask is off (`ASK`, lib/ask/flag.ts) nothing listens, so it does nothing.
 */
/** `?ask=` before a conversation's first turn names it. */
export const NEW_CONVERSATION = "new";
/** The conversation `?ask=` names, or null while it is still new. */
export const savedConversation = (id: string | null | undefined): string | null => (id && id !== NEW_CONVERSATION ? id : null);

export interface AskOpening {
  /** The RFP it's about. Left out, the shell reads it from the address. */
  rfp_id?: string;
  /** The page the person is on, as its path (`/rfps/…/drafting?requirement=…`): what Ask reads first. */
  view: string;
  /** The words the person selected, as the page shows them. */
  selection?: string;
  /** The questions the person picked, by requirement id. */
  question_ids?: string[];
  /** A first question, put in the composer for the person to send. Never sent on its own: only `send` sends it. */
  prompt?: string;
  /** The person pressed Send on the page (Today's Ask field), so the prompt goes as their turn rather than waiting in the composer. */
  send?: true;
  /** Records pinned with "Add to Ask" on a row menu; they join the tray and ride every message until removed. */
  items?: Pin[];
  /** Beside the page, or Ask's full size (`?askv=full`): the dock over the whole content area. Left out, Ask keeps the size it has (the panel when it opens). */
  size?: "dock" | "full";
}

/** A record pinned to Ask: its kind and id, its RFP for the kinds on one, and the name its chip shows (never sent). */
export interface Pin {
  kind: "rfp" | "task" | "milestone" | "question" | "library" | "finding";
  id: string;
  rfp_id?: string;
  label: string;
}

/** The window event the shell listens for. */
export const OPEN_ASK = "tsi:ask";

export function openAsk(opening: AskOpening): void {
  window.dispatchEvent(new CustomEvent<AskOpening>(OPEN_ASK, { detail: opening }));
}

const sent = new WeakSet<AskOpening>();

/**
 * The words of an opening the person sent from the page, the first time any panel takes it; null
 * for an opening that waits unsent, and for one already sent. The shell keeps its last opening, so
 * a panel that mounts again on it (Back, then Forward) must not send the person's press twice.
 */
export function toSend(opening: AskOpening | null): string | null {
  if (!opening?.send || !opening.prompt || sent.has(opening)) return null;
  sent.add(opening);
  return opening.prompt;
}
