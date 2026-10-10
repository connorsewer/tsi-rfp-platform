/**
 * R10, away and back: the words the shell shows for a turn of the person's while Ask isn't in
 * front, and their shapes. No server imports, so the browser can use them (away.ts reads them).
 */

/** The name a conversation goes by in the shell: its title, or the list's own fallback (conversations.tsx). */
export const UNTITLED = "A conversation";

export interface AskRunning {
  conversation_id: string;
  turn_id: string;
  title: string;
}

/** How a watched turn came out. "didnt_finish": it failed, was interrupted, ran past the allowance, or was lost (still marked running, but nothing has beaten for it since `TURN_STALE_MS`). */
export type AwayEnd = "done" | "needs_you" | "paused" | "stopped" | "didnt_finish";

export interface AskEnded {
  conversation_id: string;
  turn_id: string;
  title: string;
  ended: AwayEnd;
}

/** The toast's line for a turn that ended while Ask wasn't in front. None for a stop: Stop is pressed only in the panel. */
export function awayLine(e: Pick<AskEnded, "ended" | "title">): string | null {
  switch (e.ended) {
    case "done":
      return `Finished: ${e.title}`;
    case "needs_you":
      return `Needs you: ${e.title}`;
    case "paused":
      return `Paused: ${e.title}`;
    case "didnt_finish":
      return `Didn't finish: ${e.title}`;
    case "stopped":
      return null;
  }
}

/** What starts the browser tab's title while a turn of the person's runs: no words from the conversation. */
export const TITLE_DOT = "• ";

/** The title with the dot, or without it, as the turn runs or not. The same title back when it already reads so, so the watcher that calls it never loops. */
export function dotted(title: string, running: boolean): string {
  const has = title.startsWith(TITLE_DOT);
  if (running) return has ? title : `${TITLE_DOT}${title}`;
  return has ? title.slice(TITLE_DOT.length) : title;
}
