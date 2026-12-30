import { processWide } from "@/lib/shell/process-wide";

/**
 * Time zones for deadlines (D-052). Pure Intl, so client components can use it too.
 *
 * A deadline is an instant. Its wall clock belongs to the RFP's zone (`submission_timezone`),
 * and when an RFP names none, to TSI's own zone: the company works from Fort Washington, PA,
 * and the hosted server runs on the same zone (Dockerfile `TZ`).
 */
import { DAY_MS } from "./day";

export const TSI_ZONE = "America/New_York";

/**
 * D-164. Two clocks. `TSI_ZONE` stays the one stored, zone-less values were written in, so a
 * deadline or a picked day means what it meant when it was entered. The team's zone is the one
 * times are shown in and "today" turns over in, chosen in Settings › Workspace (Central until someone
 * changes it). A person can pick their own zone for display (`viewerZone`, server only).
 */
export const DEFAULT_TEAM_ZONE = "America/Chicago";
/** One per server process (D-436), so a change in Settings reaches the API routes and the background ticks at once. */
const team = processWide("team-zone", () => ({ zone: DEFAULT_TEAM_ZONE }));

/** The team's zone: where times are shown and the day turns over, unless a person picked their own. */
export const teamZone = (): string => team.zone;

/** Set once the database opens (server) or by the shell (browser); every viewer shares it. */
export function setTeamZone(zone: string | null | undefined): void {
  team.zone = (zone && zone.includes("/") ? validZone(zone) : null) ?? DEFAULT_TEAM_ZONE;
}

/** The zones a person can pick, in the words they'd use. */
export const ZONE_CHOICES: ReadonlyArray<{ zone: string; label: string }> = [
  { zone: "America/New_York", label: "Eastern" },
  { zone: "America/Chicago", label: "Central" },
  { zone: "America/Regina", label: "Saskatchewan" },
  { zone: "America/Denver", label: "Mountain" },
  { zone: "America/Phoenix", label: "Arizona" },
  { zone: "America/Los_Angeles", label: "Pacific" },
  { zone: "America/Anchorage", label: "Alaska" },
  { zone: "Pacific/Honolulu", label: "Hawaii" },
  { zone: "America/Halifax", label: "Atlantic" },
  { zone: "America/St_Johns", label: "Newfoundland" },
  { zone: "Europe/London", label: "UK" },
  { zone: "Asia/Kolkata", label: "India" },
  { zone: "Asia/Manila", label: "Philippines" },
  { zone: "UTC", label: "UTC" },
];

/** "Central" for a zone in the list, else the zone's own name. */
export const zoneLabel = (zone: string): string => ZONE_CHOICES.find((c) => c.zone === zone)?.label ?? zone.replace(/_/g, " ");

export const pickableZone = (zone: string | null | undefined): string | null => (zone && ZONE_CHOICES.some((c) => c.zone === zone) ? zone : null);

/** Words buyers write for a zone, mapped to the IANA zone that keeps daylight time right. */
const LABELS: [RegExp, string][] = [
  [/^(e[sd]?t|eastern( (standard|daylight))?( time)?|us\/eastern)$/i, "America/New_York"],
  [/^(c[sd]?t|central( (standard|daylight))?( time)?|us\/central)$/i, "America/Chicago"],
  [/^(m[sd]?t|mountain( (standard|daylight))?( time)?|us\/mountain)$/i, "America/Denver"],
  [/^(p[sd]?t|pacific( (standard|daylight))?( time)?|us\/pacific)$/i, "America/Los_Angeles"],
  [/^(a[sd]?t|atlantic( (standard|daylight))?( time)?)$/i, "America/Halifax"],
  [/^(utc|gmt|z)$/i, "UTC"],
];

/**
 * Places buyers name beside a zone word. A place outranks the word: Saskatchewan keeps no
 * daylight time, so "Central Standard Time (Regina local time)" is an hour off Chicago all summer.
 */
const PLACES: [RegExp, string][] = [
  [/\b(regina|saskatoon|saskatchewan)\b/i, "America/Regina"],
  [/\b(winnipeg|manitoba)\b/i, "America/Winnipeg"],
  [/\b(toronto|ottawa|ontario|montr[eé]al|qu[eé]bec)\b/i, "America/Toronto"],
  [/\b(vancouver|british columbia)\b/i, "America/Vancouver"],
  [/\b(edmonton|calgary|alberta)\b/i, "America/Edmonton"],
  [/\b(halifax|nova scotia|new brunswick|fredericton|moncton|prince edward island|charlottetown)\b/i, "America/Halifax"],
  [/\b(st\.? john'?s|newfoundland)\b/i, "America/St_Johns"],
  [/\b(arizona|phoenix)\b/i, "America/Phoenix"],
  [/\b(hawaii|honolulu)\b/i, "Pacific/Honolulu"],
  [/\b(alaska|anchorage)\b/i, "America/Anchorage"],
];

/** The zone of a place a label names ("Regina local time"), or null when it names none. */
export function placeZone(label: string | null | undefined): string | null {
  if (!label || label.includes("/")) return null;
  for (const [re, iana] of PLACES) if (re.test(label)) return iana;
  return null;
}

/** The IANA zone a label names, or null when it names none this code can trust. */
export function validZone(zone: string | null | undefined): string | null {
  const label = zone?.trim().replace(/\s+/g, " ");
  if (!label) return null;
  const place = placeZone(label);
  if (place) return place;
  // "Central Time (CT)", "Eastern Standard Time, local time": the zone word without the asides.
  const bare = label
    .replace(/\([^()]*\)/g, " ")
    .replace(/[,;]?\s*\blocal time\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, iana] of LABELS) if (re.test(label) || (bare && re.test(bare))) return iana;
  // Only names with a slash: bare abbreviations such as "IST" or "CST6CDT" mean different things to different readers.
  if (!label.includes("/")) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: label }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The zone a deadline is read in: the RFP's own when it names one, else TSI's. */
export const zoneOr = (zone: string | null | undefined): string => validZone(zone) ?? TSI_ZONE;

export interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(zone, f);
  }
  return f;
}

/** What a clock on the wall in `zone` reads at `at`. */
function wallParts(at: Date, zone: string): WallParts {
  const p = Object.fromEntries(formatter(zone).formatToParts(at).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, second: +p.second };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** The calendar day ("2026-10-15") in `zone` at `at`, moved `days` calendar days, never 24-hour steps (a daylight day has 23 or 25). */
export function dayInZone(at: Date, zone: string, days = 0): string {
  const p = wallParts(at, zone);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** The time of day ("23:59:00") in `zone` at `at`. */
export function timeInZone(at: Date, zone: string): string {
  const p = wallParts(at, zone);
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

function offsetAt(ms: number, zone: string): number {
  const p = wallParts(new Date(ms), zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a wall clock names in `zone`: "2026-10-15" at "23:59" in Chicago. Two passes
 * settle the offset across a daylight change. A time the spring change skips lands an hour
 * off; a time the fall change repeats takes the first (daylight) reading.
 */
export function zonedWallToUtc(date: string, time: string, zone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm, ss = 0] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm, ss);
  const first = wall - offsetAt(wall, zone);
  const second = wall - offsetAt(first, zone);
  if (second === first) {
    // The fall repeat: an hour earlier may read the same wall clock, and that reading comes first.
    const earlier = first - 3_600_000;
    if (earlier + offsetAt(earlier, zone) === wall) return new Date(earlier);
  }
  return new Date(second);
}

/** Whole calendar days from `from` to `to`, both read in `zone`. */
export function calendarDaysBetween(from: Date, to: Date, zone: string): number {
  const a = dayInZone(from, zone);
  const b = dayInZone(to, zone);
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** Midnight that starts the day `at` falls on in `zone` (the team's unless given), moved `days` whole days. */
export function startOfDayIn(at: Date, zone: string = teamZone(), days = 0): Date {
  const day = new Date(`${dayInZone(at, zone)}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return zonedWallToUtc(day.toISOString().slice(0, 10), "00:00", zone);
}

/**
 * The one "days left" count: whole calendar days from `now` to `due`, both read on one clock.
 * Due today is 0, tomorrow 1, yesterday -1. The clock is `zone` when it names one, else TSI's,
 * so the answer never depends on the server's zone. The due time is read like any stored one (`readInstant`, a zone-less
 * wall clock in `zone`), never as a `Date` a caller already parsed on some other clock. Null when there is nothing to count to.
 */
export function daysLeft(due: string | null | undefined, now: Date = new Date(), zone?: string | null): number | null {
  const at = readInstant(due, zone);
  return at && !Number.isNaN(at.getTime()) ? calendarDaysBetween(now, at, zoneOr(zone)) : null;
}

/** End of a calendar day in a zone, for "due by" dates a person picks without a time. */
export const endOfDayIn = (date: string, zone = TSI_ZONE): string => zonedWallToUtc(date, "23:59:00", zone).toISOString();

/**
 * A date and time as an ISO instant, or null when the text is not a whole, real one.
 * A wall clock with no offset is read in `zone` (TSI's when it names none).
 */
export function instantOrNull(value: string, zone?: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = "00", offset] = m;
  // Every part must name a real moment: no Feb 30, no 25:99, no text trailing after the time.
  const real = new Date(Date.UTC(+y, +mo - 1, +d));
  if (real.getUTCMonth() !== +mo - 1 || real.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return null;
  if (offset) {
    const parsed = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset.toUpperCase() === "Z" ? "Z" : offset.length === 5 ? `${offset.slice(0, 3)}:${offset.slice(3)}` : offset}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  // A wall clock with no offset is read in the RFP's zone (TSI's when it names none) and stored as an instant.
  return zonedWallToUtc(`${y}-${mo}-${d}`, `${h}:${mi}:${s}`, zoneOr(zone)).toISOString();
}

/** A date and time that carries its own zone: Z or an offset. Seconds and milliseconds are optional. */
export const INSTANT_TEXT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * How a due time is stored: only as a real instant that carries its zone, so every reader, `new Date`
 * included, reads the same moment. A bare day or a clock time with no zone is not one: turn it into an instant first, on the
 * clock it belongs to (`instantOrNull`, `endOfDayIn`, `readInstant(...).toISOString()`).
 */
export const isStoredInstant = (value: string): boolean => INSTANT_TEXT.test(value.trim()) && instantOrNull(value) !== null;

/**
 * An instant from what a row stores: an ISO instant, a wall clock with no offset (read in
 * `zone`), or a bare day (noon in `zone`, so the day never slips). Null when unreadable.
 */
export function readInstant(value: string | null | undefined, zone?: string | null): Date | null {
  if (!value) return null;
  const iso = instantOrNull(value, zone);
  if (iso) return new Date(iso);
  const text = value.trim();
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? zonedWallToUtc(text, "12:00", zoneOr(zone)) : new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * What to store for a due time that a person, a document or an import gives: the moment `readInstant`
 * reads, as an instant with Z, so the stored value reads the same on every clock and in every reader. Null when it reads nothing.
 */
export const storedInstant = (value: string | null | undefined, zone?: string | null): string | null =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) && !isRealDay(value.trim()) ? null : (readInstant(value, zone)?.toISOString() ?? null);

/** Whether "2026-02-30" names a day the calendar has: no Feb 30, no month 13. */
export function isRealDay(day: string): boolean {
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** A stored due time's moment in milliseconds, read as `readInstant` reads it; NaN when it reads nothing. For sorting and comparing. */
export const instantMs = (value: string | null | undefined, zone?: string | null): number => readInstant(value, zone)?.getTime() ?? Number.NaN;

/** A picked day ("2026-10-01") as the end of that day on TSI's Eastern clock, so it reads as that day on every US clock (D-164); null for anything else. */
export const endOfDayOrNull = (date: string | null | undefined): string | null =>
  date && /^\d{4}-\d{2}-\d{2}$/.test(date.trim()) && instantOrNull(`${date.trim()}T23:59`) ? endOfDayIn(date.trim()) : null;
