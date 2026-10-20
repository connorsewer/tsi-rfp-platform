import { instantOrNull, placeZone, validZone } from "@/lib/time/zone";

/**
 * A deadline as an ISO instant, or null when the text is not a whole, real date and time.
 * A wall clock with no offset is read in `zone` (D-052; kept the zone beside
 * it in `submission_timezone`, but every reader then read it in the server's zone).
 */
export function isoOrNull(value: string, zone?: string | null): string | null {
  // "2026-10-30 14:00 (Pacific Time)": a zone the model wrote after the time, read as the zone when a clock can read it.
  const m = /^(.*\d)\s*\(([^()]+)\)\s*$/.exec(value.trim());
  if (m && validZone(m[2])) return instantOrNull(m[1], m[2]);
  // "2026-10-21 14:00 Central Standard Time (Regina local time)": text after the clock is read only when it names a
  // place, which settles the zone. A bare "14:00 CST" stays refused (D-052): Saskatchewan's CST isn't Chicago's.
  const w = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?)\s+([^\d\s].*)$/.exec(value.trim());
  if (w && placeZone(w[2])) return instantOrNull(w[1], placeZone(w[2]));
  return instantOrNull(value, zone);
}
