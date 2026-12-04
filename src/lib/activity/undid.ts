import { reversedType } from "@/lib/actions/reverse";
import { companyCertificationWords, usCertificationWords } from "@/lib/facts/company-value-words";
import { eventLabel } from "./events";

/**
 * An event's label as the record shows it. An event Undo this turn wrote to take another back says
 * so, "Undid: Plan task assigned": the record is append-only, so the pair stays in
 * view and reads plainly rather than as the same act twice. An Ask card closed for a fresh one in
 * its place reads as replaced, never as rejected: nobody turned it down.
 */
export function shownLabel(event: { event_type: string; metadata: unknown }): string {
  const undid = reversedType(event);
  if (undid) return `Undid: ${eventLabel(undid)}`;
  // D-352: a row put back on Requirements names the removal it took back without cancelling it.
  if (typeof (event.metadata as { put_back_of?: unknown } | null)?.put_back_of === "string") return "Put back on the list";
  // D-382: a person's word that the RFP does not state a field is not a confirmation of a value.
  if (event.event_type === "extraction.field_confirmed" && (event.metadata as { not_stated?: unknown } | null)?.not_stated === true) return "Field not stated in the RFP";
  if (event.event_type === "extraction.field_confirmed" && (event.metadata as { not_stated_undone?: unknown } | null)?.not_stated_undone === true) return "Not stated taken back";
  if (event.event_type === "proposed_change.rejected" && typeof (event.metadata as { replaced_by?: unknown } | null)?.replaced_by === "string") return "Replaced by a fresh card";
  // D-602: a change to a company's own certification set names the set.
  if (event.event_type === "fact.company_value_set") return companyCertificationWords(event.metadata) ?? eventLabel(event.event_type);
  if (event.event_type === "fact.value_changed") return usCertificationWords(event.metadata) ?? eventLabel(event.event_type);
  return eventLabel(event.event_type);
}
