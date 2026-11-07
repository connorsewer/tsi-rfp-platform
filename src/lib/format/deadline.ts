import { readInstant, zoneOr } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { momentWords } from "@/lib/format/date";

/**
 * X-15: the three named forms a date takes in the app, so one moment is not written six ways.
 * New helpers only: they sit beside `formatDeadlineTime` and `monthDayTime` and change what neither returns.
 *
 *  - deadline-full:  "Oct 22, 2:00 PM Central time", the deadline with its time and zone (header, packet, the RFPs table).
 *  - deadline-short: "Thu, Oct 22", the deadline's day alone (a list that already says "In 6 days").
 *  - event time:     "Sep 24, 2:05 PM Central time", something that happened or is due, on the viewer's clock (D-359, X-30).
 */
export const deadlineFull = formatDeadlineTime;

/** "Thu, Oct 22" on the deadline's own clock; "No deadline yet" when none. */
export function deadlineShort(iso: string | null, timezone: string | null): string {
  if (!iso) return "No deadline yet";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zoneOr(timezone) });
}

/** "Sep 24, 2:05 PM Central time" on the viewer's clock, the D-359 form with the zone as a name; "Not set" when none. */
export function eventTime(iso: string | null, zone: string = shownZone()): string {
  return iso ? momentWords(iso, zone) : "Not set";
}
