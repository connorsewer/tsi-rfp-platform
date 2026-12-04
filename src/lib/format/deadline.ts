import { readInstant, zoneOr } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { momentWords } from "@/lib/format/date";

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
