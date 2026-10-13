import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import { encode } from "@/lib/tsi/governance-map";

/**
 * Pure and client-safe: a gate disposition's choices as the gate form (`components/extract/gate-form.tsx`) offers them, and
 * the props the Requirements page gives that form, so Ask's always-human card draws the same form from the same gate (WO-ask
 * step 3, 2b).
 */

/** The dispositions a suggestion points at. A different pick asks why it differs. */
export const SUGGESTED_DISPOSITION: Record<string, readonly string[]> = {
  pass_candidate: ["pass"],
  conditional_candidate: ["exception_approved", "equivalent_control_accepted"],
  unresolved: ["unresolved"],
  likely_fail_candidate: ["fail"],
};

/** Backlog M19: the two ways past an unmet gate, said under the choices once one is picked. */
export const EXCEPTION_HELP: Record<string, string> = {
  exception_approved: "TSI doesn't meet it, and leadership accepts the gap.",
  equivalent_control_accepted: "TSI meets it another way, with an equivalent control.",
};

export function differsFromSuggestion(suggested: string | null | undefined, disposition: string): boolean {
  if (!suggested || !disposition) return false;
  return !(SUGGESTED_DISPOSITION[suggested] ?? []).includes(disposition);
}

/**
 * The one disposition a gate's system classification points at, for the card's dashed "suggested" mark; null when it points
 * at two (a conditional gate passes by an exception or an equivalent control, and only the person knows which).
 */
export function suggestedDisposition(classification: string | null | undefined): string | null {
  const points = classification ? SUGGESTED_DISPOSITION[classification] : undefined;
  return points?.length === 1 ? points[0] : null;
}

/** The six dispositions in the form's order and words, with the form's line under the two ways past an unmet gate. */
export const GATE_DISPOSITION_OPTIONS = GATE_FINAL_DISPOSITION.map((d) => ({ value: d, label: encode("gate_disposition", d).label, ...(EXCEPTION_HELP[d] ? { hint: EXCEPTION_HELP[d] } : {}) }));

/**
 * The serializable props the Requirements page gives `GateForm` for one gate: the gate, the disposition recorded now, and the
 * system's classification as the suggestion. The functions it takes (`record`, `onRecorded`, `hold`) are each caller's own.
 */
export const gateFormProps = (rfp_id: string, g: { gate_id: string; disposition: string; classification: string }) => ({ rfpId: rfp_id, gateId: g.gate_id, current: g.disposition, suggested: g.classification });
