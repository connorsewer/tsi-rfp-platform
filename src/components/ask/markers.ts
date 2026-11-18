import { weekdayMonthDay } from "@/lib/format/date";
import type { ShownTurn } from "./use-ask";
import { DAY_MS } from "@/lib/time/day";

/** A calendar day in the team's zone, comparable as a string. */
const dayOf = (iso: string, zone: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: zone });

/** "Today", "Yesterday", or the weekday and date, as a day break says it. */
export function dayWords(iso: string, zone: string, now: Date): string {
  const day = dayOf(iso, zone);
  if (day === dayOf(now.toISOString(), zone)) return "Today";
  if (day === dayOf(new Date(now.getTime() - DAY_MS).toISOString(), zone)) return "Yesterday";
  return weekdayMonthDay(iso, zone);
}

/**
 * DESIGN.md Ask "Markers": what changed around the conversation before this turn. A day break
 * when it starts on a different day from the turn before (and above the first turn shown when that
 * wasn't today), and "You moved to …" when it was asked on a different page, named by its title,
 * never a path. A turn with no page title says nothing about moving.
 */
export function markersBefore(previous: Pick<ShownTurn, "started_at" | "context"> | null, turn: Pick<ShownTurn, "started_at" | "context">, zone: string, now: Date): string[] {
  const out: string[] = [];
  const day = dayWords(turn.started_at, zone, now);
  if (previous ? dayOf(previous.started_at, zone) !== dayOf(turn.started_at, zone) : day !== "Today") out.push(day);
  const from = previous?.context?.title;
  const to = turn.context?.title;
  if (from && to && from !== to) out.push(`You moved to ${to}`);
  return out;
}
