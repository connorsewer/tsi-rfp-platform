/** Deadline display. The timezone is part of the answer, never dropped (BR-021). */
export function formatDeadline(iso: string | null, timezone: string | null): string {
  if (!iso) return "Not extracted";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return timezone ? `${date} ${timezone}` : date;
}

export function daysUntil(iso: string | null, now = new Date()): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.ceil((d.getTime() - now.getTime()) / 86_400_000);
}

export function dueInLabel(iso: string | null, now = new Date()): string {
  const days = daysUntil(iso, now);
  if (days === null) return "No deadline recorded";
  if (days < 0) return `Overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  if (days === 0) return "Due today";
  return `Due in ${days} ${days === 1 ? "day" : "days"}`;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * "Oct 22, 2:00 PM CST" for the RFP header (shell.md). Uses the RFP's IANA timezone when set; otherwise
 * the wall time and offset the source text carried ("2026-10-22T14:00:00-06:00" reads "2:00 PM UTC−6");
 * otherwise UTC, said out loud. The timezone is never dropped (BR-021).
 */
export function formatDeadlineTime(iso: string | null, timezone: string | null, source?: string | null): string {
  if (!iso) return "Not extracted";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  if (timezone) {
    try {
      return d.toLocaleString("en-US", { ...opts, timeZone: timezone, timeZoneName: "short" });
    } catch {
      // Not an IANA name: fall through and show it as written.
      return `${d.toLocaleString("en-US", { ...opts, timeZone: "UTC" })} ${timezone}`;
    }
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
  return `${d.toLocaleString("en-US", { ...opts, timeZone: "UTC" })} UTC`;
}
