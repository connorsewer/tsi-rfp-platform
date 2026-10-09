import { reversedType } from "@/lib/actions/reverse";
import { eventLabel } from "./events";

/**
 * An event's label as the record shows it. An event Undo this turn wrote to take another back says
 * so, "Undid: Plan task assigned" (WO-ask step 2): the record is append-only, so the pair stays in
 * view and reads plainly rather than as the same act twice.
 */
export function shownLabel(event: { event_type: string; metadata: unknown }): string {
  const undid = reversedType(event);
  return undid ? `Undid: ${eventLabel(undid)}` : eventLabel(event.event_type);
}
