import { reversedType } from "@/lib/actions/reverse";
import { eventLabel } from "./events";

/**
 * An event's label as the record shows it. An event Undo this turn wrote to take another back says
 * so, "Undid: Plan task assigned" (WO-ask step 2): the record is append-only, so the pair stays in
 * view and reads plainly rather than as the same act twice. An Ask card closed for a fresh one in
 * its place reads as replaced, never as rejected: nobody turned it down (audit B5).
 */
export function shownLabel(event: { event_type: string; metadata: unknown }): string {
  const undid = reversedType(event);
  if (undid) return `Undid: ${eventLabel(undid)}`;
  if (event.event_type === "proposed_change.rejected" && typeof (event.metadata as { replaced_by?: unknown } | null)?.replaced_by === "string") return "Replaced by a fresh card";
  return eventLabel(event.event_type);
}
