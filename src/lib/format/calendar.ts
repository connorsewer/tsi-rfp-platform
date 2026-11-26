/**
 * Calendar days as ISO strings (yyyy-mm-dd), for the date picker. A day has
 * no time and no zone, so the arithmetic runs in UTC and a daylight-saving change can't shift it.
 */
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDay(value: string): boolean {
  const m = DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

const parse = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = parse(day);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

/** Same day of the month, or the month's last day when it has fewer (Jan 31 + 1 month is Feb 28). */
export function addMonths(day: string, n: number): string {
  const d = parse(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return iso(target);
}

/** Sunday-first weekday, 0 to 6. */
export const weekday = (day: string): number => parse(day).getUTCDay();

/** Six weeks from the Sunday on or before the 1st, so the grid never changes height between months. */
export function monthGrid(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export const sameMonth = (a: string, b: string): boolean => a.slice(0, 7) === b.slice(0, 7);

export function clampDay(day: string, min?: string | null, max?: string | null): string {
  if (min && day < min) return min;
  if (max && day > max) return max;
  return day;
}

export const outOfRange = (day: string, min?: string | null, max?: string | null): boolean => (!!min && day < min) || (!!max && day > max);

const fmt = (day: string, options: Intl.DateTimeFormatOptions) => parse(day).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });

/** "October 2026", the grid's heading. */
export const monthTitle = (day: string): string => fmt(day, { month: "long", year: "numeric" });

/** "Mon, Oct 19, 2026", what the closed picker shows. */
export const dayLabel = (day: string): string => fmt(day, { weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** "Oct 19, 2026", what a closed picker in a narrow table column shows, so the year is never cut. */
export const shortDayLabel = (day: string): string => fmt(day, { month: "short", day: "numeric", year: "numeric" });

/** "Monday, October 19, 2026", what a screen reader hears on a day in the grid. */
export const dayName = (day: string): string => fmt(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

export function todayIn(zone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthOf = (word: string): number => {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w.length < 3) return -1;
  return MONTHS.findIndex((m, i) => w.startsWith(m) && (w.length === 3 || "january february march april may june july august september october november december".split(" ")[i].startsWith(w)));
};

/**
 * A typed day (the picker's text field), read back as yyyy-mm-dd, or null when it
 * isn't one. Takes "2026-11-17", "11/17", "11/17/2026", "Nov 17", "November 17, 2026" and "17 Nov".
 * Without a year it is the nearest such day to `today`, so "Jan 5" typed in December is next January.
 */
export function parseTypedDay(text: string, today: string): string | null {
  const t = text.trim().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!t) return null;
  if (DAY.test(t)) return isIsoDay(t) ? t : null;
  let month = -1;
  let day = NaN;
  let year: number | null = null;
  const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(t);
  const named = /^([a-z.]+) (\d{1,2})(?: (\d{4}))?$/i.exec(t);
  const dayFirst = /^(\d{1,2}) ([a-z.]+)(?: (\d{4}))?$/i.exec(t);
  if (slash) [month, day, year] = [+slash[1] - 1, +slash[2], slash[3] ? +slash[3].padStart(4, "20") : null];
  else if (named) [month, day, year] = [monthOf(named[1]), +named[2], named[3] ? +named[3] : null];
  else if (dayFirst) [month, day, year] = [monthOf(dayFirst[2]), +dayFirst[1], dayFirst[3] ? +dayFirst[3] : null];
  if (month < 0 || month > 11 || !(day >= 1)) return null;
  const at = (y: number) => `${y}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (year !== null) return isIsoDay(at(year)) ? at(year) : null;
  const y = Number(today.slice(0, 4));
  const near = [y - 1, y, y + 1].map(at).filter(isIsoDay);
  if (!near.length) return null;
  const gap = (d: string) => Math.abs(parse(d).getTime() - parse(today).getTime());
  return near.reduce((best, d) => (gap(d) < gap(best) ? d : best));
}
