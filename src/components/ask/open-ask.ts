/**
 * WO-ask step 1 item 7. Opens Ask in the dock from anywhere on a page, such as Writer's selection
 * toolbar: the shell listens, opens the Ask tab and carries the opening into the conversation as
 * its context. While Ask is off (`ASK`, lib/ask/flag.ts) nothing listens, so it does nothing.
 */
export interface AskOpening {
  /** The RFP it's about. Left out, the shell reads it from the address. */
  rfp_id?: string;
  /** The page the person is on, as its path (`/rfps/…/drafting?requirement=…`): what Ask reads first. */
  view: string;
  /** The words the person selected, as the page shows them. */
  selection?: string;
  /** The questions the person picked, by requirement id. */
  question_ids?: string[];
  /** A first question, put in the composer for the person to send. Never sent on its own. */
  prompt?: string;
  /** Beside the page, or Ask's full size (`?askv=full`): the dock over the whole content area. Left out, Ask keeps the size it has (the panel when it opens). */
  size?: "dock" | "full";
}

/** The window event the shell listens for. */
export const OPEN_ASK = "tsi:ask";

export function openAsk(opening: AskOpening): void {
  window.dispatchEvent(new CustomEvent<AskOpening>(OPEN_ASK, { detail: opening }));
}
