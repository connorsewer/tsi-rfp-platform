import { weekdayMonthDay } from "@/lib/format/date";
import type { ShownTurn } from "./use-ask";
import { DAY_MS } from "@/lib/time/day";

/** In the team's zone, comparable as a string. */
const dayOf = (iso: string, zone: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: zone });

export function dayWords(iso: string, zone: string, now: Date): string {
  const day = dayOf(iso, zone);
  if (day === dayOf(now.toISOString(), zone)) return "Today";
  if (day === dayOf(new Date(now.getTime() - DAY_MS).toISOString(), zone)) return "Yesterday";
  return weekdayMonthDay(iso, zone);
}

/** DESIGN.md Ask "Markers". A page is named by its title, never a path; no title says nothing about moving. */
export function markersBefore(previous: Pick<ShownTurn, "started_at" | "context"> | null, turn: Pick<ShownTurn, "started_at" | "context">, zone: string, now: Date): string[] {
  const out: string[] = [];
  const day = dayWords(turn.started_at, zone, now);
  if (previous ? dayOf(previous.started_at, zone) !== dayOf(turn.started_at, zone) : day !== "Today") out.push(day);
  const from = previous?.context?.title;
  const to = turn.context?.title;
  if (from && to && from !== to) out.push(`You moved to ${to}`);
  return out;
}
