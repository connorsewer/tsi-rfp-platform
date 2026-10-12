import { daysLeft, readInstant, validZone, zoneOr } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";

/** Deadline display. The timezone is part of the answer, never dropped (BR-021). The day is the deadline's own (D-052). */
export function formatDeadline(iso: string | null, timezone: string | null): string {
  if (!iso) return "No deadline yet";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zoneOr(timezone) });
  if (!timezone) return date;
  // The zone as people say it ("EDT"), never its id (DESIGN.md Voice); a label no clock reads stays as the buyer wrote it.
  const own = validZone(timezone);
  const said = own && new Intl.DateTimeFormat("en-US", { timeZone: own, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value;
  // An offset zone ("GMT-3") wraps as one word: its sign takes a hyphen no line breaks at.
  return `${date} ${said ? said.replace(/[-\u2212]/g, "\u2011") : timezone}`;
}

/** True once the deadline's moment has gone by, even on the day itself. */
export function isPast(iso: string | null, now = new Date(), timezone?: string | null): boolean {
  const d = readInstant(iso, timezone);
  return !!d && d.getTime() <= now.getTime();
}

export function dueInLabel(iso: string | null, now = new Date(), timezone?: string | null): string {
  // Calendar days on the deadline's own clock (D-053), TSI's when it names none.
  const days = daysLeft(iso, now, timezone);
  if (days === null) return "No deadline recorded";
  if (days < 0) return `Overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  if (days === 0) return isPast(iso, now, timezone) ? "Past due today" : "Due today";
  return `Due in ${days} ${days === 1 ? "day" : "days"}`;
}

/** A moment on the viewer's clock (the team's unless given), the same on the server and in any browser (D-052, D-164). */
export function formatDateTime(iso: string | null, zone: string = shownZone()): string {
  if (!iso) return "Not set";
  const d = readInstant(iso);
  if (!d) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone });
}

/**
 * "Oct 22, 2:00 PM CST" for the RFP header (shell.md). Uses the RFP's IANA timezone when set; otherwise
 * the wall time and offset the source text carried ("2026-10-22T14:00:00-06:00" reads "2:00 PM UTC−6");
 * otherwise the viewer's zone (the team's unless given), said out loud. The timezone is never dropped (BR-021).
 */
export function formatDeadlineTime(iso: string | null, timezone: string | null, source?: string | null, zone: string = shownZone()): string {
  if (!iso) return "No deadline yet";
  const d = readInstant(iso, timezone);
  if (!d) return iso;
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  if (timezone) {
    const own = validZone(timezone);
    if (own) return d.toLocaleString("en-US", { ...opts, timeZone: own, timeZoneName: "short" });
    // A label no clock can read ("local time"): the viewer's clock, with the label as the buyer wrote it.
    return `${d.toLocaleString("en-US", { ...opts, timeZone: zone, timeZoneName: "short" })}, given as ${timezone}`;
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
  // No zone named: the viewer's clock, said out loud (D-052, D-164).
  return d.toLocaleString("en-US", { ...opts, timeZone: zone, timeZoneName: "short" });
}

/**
 * Audit U3-08: the deadline on the viewer's clock ("3:00 PM CDT", the team's unless given) when the
 * header shows it on the buyer's clock at a different hour, so one deadline never reads as two.
 * Null when both clocks agree.
 */
export function tsiDeadlineTime(iso: string | null, timezone: string | null, source?: string | null, zone: string = shownZone()): string | null {
  if (!iso) return null;
  const d = readInstant(iso, timezone);
  if (!d) return null;
  const shown = formatDeadlineTime(iso, timezone, source, zone);
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short" };
  const tsi = d.toLocaleString("en-US", opts);
  const tsiFull = d.toLocaleString("en-US", { ...opts, month: "short", day: "numeric" });
  return shown === tsiFull || shown.startsWith(`${tsiFull},`) ? null : tsi;
}
