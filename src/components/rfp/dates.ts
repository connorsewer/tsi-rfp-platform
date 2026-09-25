import { calendarDaysBetween, readInstant, TSI_ZONE, validZone, zoneOr } from "@/lib/time/zone";

/** Deadline display. The timezone is part of the answer, never dropped (BR-021). The day is the deadline's own (D-052). */
export function formatDeadline(iso: string | null, timezone: string | null): string {
  if (!iso) return "No deadline yet";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zoneOr(timezone) });
  return timezone ? `${date} ${timezone}` : date;
}

/** Calendar days until the deadline on its own clock (D-052): 0 is today, negative has passed. */
export function daysUntil(iso: string | null, now = new Date(), timezone?: string | null): number | null {
  const d = readInstant(iso, timezone);
  return d ? calendarDaysBetween(now, d, zoneOr(timezone)) : null;
}

/** True once the deadline's moment has gone by, even on the day itself. */
export function isPast(iso: string | null, now = new Date(), timezone?: string | null): boolean {
  const d = readInstant(iso, timezone);
  return !!d && d.getTime() <= now.getTime();
}

export function dueInLabel(iso: string | null, now = new Date(), timezone?: string | null): string {
  const days = daysUntil(iso, now, timezone);
  if (days === null) return "No deadline recorded";
  if (days < 0) return `Overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  if (days === 0) return isPast(iso, now, timezone) ? "Past due today" : "Due today";
  return `Due in ${days} ${days === 1 ? "day" : "days"}`;
}

/** A moment on TSI's clock, the same on the server and in any browser (D-052). */
export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = readInstant(iso);
  if (!d) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: TSI_ZONE });
}

/**
 * "Oct 22, 2:00 PM CST" for the RFP header (shell.md). Uses the RFP's IANA timezone when set; otherwise
 * the wall time and offset the source text carried ("2026-10-22T14:00:00-06:00" reads "2:00 PM UTC−6");
 * otherwise TSI's zone, said out loud. The timezone is never dropped (BR-021).
 */
export function formatDeadlineTime(iso: string | null, timezone: string | null, source?: string | null): string {
  if (!iso) return "No deadline yet";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  if (timezone) {
    const zone = validZone(timezone);
    if (zone) return d.toLocaleString("en-US", { ...opts, timeZone: zone, timeZoneName: "short" });
    // A label no clock can read ("local time"): TSI's clock, with the label as the buyer wrote it.
    return `${d.toLocaleString("en-US", { ...opts, timeZone: TSI_ZONE, timeZoneName: "short" })}, given as ${timezone}`;
  }
  const m = source ? /([+-])(\d{2}):?(\d{2})$/.exec(source.trim()) : null;
  // The offset still holds when only the day moved (an addendum, D-032): same time of day as the source.
  const sourceAt = source ? new Date(source) : null;
  if (m && sourceAt && !Number.isNaN(sourceAt.getTime()) && sourceAt.toISOString().slice(11) === d.toISOString().slice(11)) {
    const minutes = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
    const wall = new Date(d.getTime() + minutes * 60_000);
    const hours = minutes / 60;
    const label = `UTC${hours < 0 ? "−" : "+"}${Math.abs(hours)}`;
    return `${wall.toLocaleString("en-US", { ...opts, timeZone: "UTC" })} ${label}`;
  }
  // No zone named: TSI's clock, said out loud (D-052).
  return d.toLocaleString("en-US", { ...opts, timeZone: TSI_ZONE, timeZoneName: "short" });
}

/**
 * Audit U3-08: the deadline on TSI's clock ("4:00 PM EDT") when the header shows it on the buyer's
 * clock at a different hour, so one deadline never reads as two. Null when both clocks agree.
 */
export function tsiDeadlineTime(iso: string | null, timezone: string | null, source?: string | null): string | null {
  if (!iso) return null;
  const d = readInstant(iso, timezone);
  if (!d) return null;
  const shown = formatDeadlineTime(iso, timezone, source);
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", timeZone: TSI_ZONE, timeZoneName: "short" };
  const tsi = d.toLocaleString("en-US", opts);
  const tsiFull = d.toLocaleString("en-US", { ...opts, month: "short", day: "numeric" });
  return shown === tsiFull || shown.startsWith(`${tsiFull},`) ? null : tsi;
}
