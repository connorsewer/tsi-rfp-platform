/**
 * Calendar days as ISO strings (yyyy-mm-dd), for the date picker (design audit B17). A day has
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

/** "Monday, October 19, 2026", what a screen reader hears on a day in the grid. */
export const dayName = (day: string): string => fmt(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

/** Today in the given zone, as a calendar day. */
export function todayIn(zone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
