/**
 * D-345. The day this browser last opened What is new, kept in the browser like the rail's own
 * choices: no column, so a new device starts fresh. Nothing stored shows the dot once with no "New"
 * marks; opening What is new stores today. Storage can be missing or refuse (a private window), so
 * every read and write is guarded, and the page reads the same without it.
 */
const KEY = "signet.whatsNewSeen";
/** Said when the day is stored, so the rail's dot goes without a reload. */
export const SEEN_EVENT = "signet:whats-new-seen";

export function seenDay(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function storeSeen(day: string) {
  try {
    window.localStorage.setItem(KEY, day);
  } catch {
    // Not kept: the dot shows again next time, which is the safe side.
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

/** Whether Help shows its dot: nothing stored yet, or a line newer than the day stored. */
export const hasNew = (seen: string | null, latest: string) => !seen || latest > seen;

/** Whether a line says "New": only against a day stored before this visit. */
export const isNew = (seen: string | null, date: string) => !!seen && date > seen;

/** Today in Eastern time, as YYYY-MM-DD: due days and What is new dates are Eastern. */
export const todayEastern = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
