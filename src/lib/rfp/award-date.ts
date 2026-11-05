import { dayInZone, instantOrNull, zoneOr } from "@/lib/time/zone";

/**
 * D-382. When the buyer expects to award: a day ("2026-12-15") or a month only ("2026-12"), never a time.
 * RFPs often give only a month ("December 2026"), and an award has no hour anyone plans on. A value
 * stored before D-382 is an instant; it reads as its day on the RFP's clock.
 */
export const AWARD_FIELD = "award_expected_datetime";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const pad = (n: number) => String(n).padStart(2, "0");

function realDay(y: number, m: number, d: number): string | null {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

const monthOf = (word: string): number | null => {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w.length < 3) return null;
  const i = MONTHS.findIndex((m) => m.startsWith(w));
  return i < 0 ? null : i + 1;
};

const sane = (y: number) => y >= 2000 && y <= 2100;

/**
 * What a person typed or the read found, as the stored form: "YYYY-MM-DD" or "YYYY-MM", or null when it names
 * no real day or month. Takes "2026-12-15", "2026-12", "12/15/2026", "December 15, 2026", "15 December 2026",
 * "Dec 2026", "December, 2026", and a date with a time (the time is dropped; an instant is read on `zone`).
 */
export function awardValue(text: string, zone?: string | null): string | null {
  const s = text.trim().replace(/\s+/g, " ");
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return sane(+m[1]) ? realDay(+m[1], +m[2], +m[3]) : null;
  m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) return sane(+m[1]) && +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${m[2]}` : null;
  // A date with a time: the day it falls on, on the RFP's clock when it carries an offset.
  m = /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}/.exec(s);
  if (m) {
    const iso = /(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? instantOrNull(s) : null;
    return iso ? dayInZone(new Date(iso), zoneOr(zone)) : sane(+m[1]) ? realDay(+m[1], +m[2], +m[3]) : null;
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return sane(+m[3]) ? realDay(+m[3], +m[1], +m[2]) : null;
  m = /^(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return sane(+m[2]) && +m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${pad(+m[1])}` : null;
  // Words: "December 15, 2026", "Dec. 15 2026", "15 December 2026", "December 2026", "December, 2026".
  m = /^([A-Za-z]+\.?) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
  if (m && monthOf(m[1]) && sane(+m[3])) return realDay(+m[3], monthOf(m[1]) as number, +m[2]);
  m = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+\.?),? (\d{4})$/.exec(s);
  if (m && monthOf(m[2]) && sane(+m[3])) return realDay(+m[3], monthOf(m[2]) as number, +m[1]);
  m = /^([A-Za-z]+\.?),? (\d{4})$/.exec(s);
  if (m && monthOf(m[1]) && sane(+m[2])) return `${m[2]}-${pad(monthOf(m[1]) as number)}`;
  return null;
}

/** Whether a stored value names a month only. */
export const monthOnly = (stored: string): boolean => /^\d{4}-\d{2}$/.test(stored.trim());

/**
 * A stored award date as people read it: "December 2026" or "Dec 15, 2026". An instant stored before D-382 reads
 * as its day on the RFP's clock. Anything else is shown as it is.
 */
export function awardWords(stored: string, zone?: string | null): string {
  const v = awardValue(stored, zone);
  if (!v) return stored;
  const [y, mo, d] = v.split("-").map(Number);
  const at = new Date(Date.UTC(y, mo - 1, d ?? 1, 12));
  return d
    ? at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    : at.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** The error a value that names no day or month gets, on every path that takes one. */
export const AWARD_FORMAT = "Enter a date, or a month and year, for example Dec 15, 2026 or December 2026.";
