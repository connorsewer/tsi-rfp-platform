import { cache } from "react";
import { teamZone } from "./zone";

/**
 * D-164. The zone this request shows times in, for code that formats without a zone in hand.
 * A page sets it first thing (`showViewerTimes` in lib/shell/viewer-zone.ts); React's per-request
 * cache keeps it to this request, so two people's pages never trade zones. Anywhere else (a
 * client component, a job, a route) it is the team's zone, so the server's first paint and the
 * browser always agree; client components pass `useZone()` to show the person's own.
 */
const holder = cache((): { zone: string | null } => ({ zone: null }));

export function setRequestZone(zone: string): void {
  if (typeof window === "undefined") holder().zone = zone;
}

/** The zone to show a time in when the caller names none. */
export function shownZone(): string {
  return (typeof window === "undefined" ? holder().zone : null) ?? teamZone();
}
