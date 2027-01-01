import { weekdayMonthDay } from "@/lib/format/date";
import type { ShownTurn } from "./use-ask";
import { dayInZone } from "@/lib/time/zone";

export function dayWords(iso: string, zone: string, now: Date): string {
  const day = dayInZone(new Date(iso), zone);
  if (day === dayInZone(now, zone)) return "Today";
  if (day === dayInZone(now, zone, -1)) return "Yesterday";
  return weekdayMonthDay(iso, zone);
}

/** DESIGN.md Ask "Markers". A page is named by its title, never a path; no title says nothing about moving. */
export function markersBefore(previous: Pick<ShownTurn, "started_at" | "context"> | null, turn: Pick<ShownTurn, "started_at" | "context">, zone: string, now: Date): string[] {
  const out: string[] = [];
  const day = dayWords(turn.started_at, zone, now);
  if (previous ? dayInZone(new Date(previous.started_at), zone) !== dayInZone(new Date(turn.started_at), zone) : day !== "Today") out.push(day);
  const from = previous?.context?.title;
  const to = turn.context?.title;
  if (from && to && from !== to) out.push(`You moved to ${to}`);
  return out;
}
