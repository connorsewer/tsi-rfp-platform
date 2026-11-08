import { label } from "@/lib/rfp/labels";
import { stageLabel, stageOfState } from "@/lib/rfp/stages";

/**
 * DESIGN.md Voice: a person never reads an enum. Where a sentence says where an RFP stands, it
 * says it in the stage bar's words ("This RFP is in Draft", "This RFP is closed (lost)"), never
 * the lifecycle value with its underscores swapped for spaces ("This RFP is lost closed").
 */

const CLOSED_HOW: Record<string, string> = {
  won_closed: "won",
  lost_closed: "lost",
  cancelled_closed: "cancelled",
  withdrawn_closed: "withdrawn",
  no_pursue_closed: "not pursued",
};

/** Finishes "This RFP is …": "in Draft", "submitted", "closed (lost)". */
export function rfpIs(state: string | null | undefined): string {
  if (!state) return "in an unknown state";
  if (CLOSED_HOW[state]) return `closed (${CLOSED_HOW[state]})`;
  if (state === "submitted") return "submitted";
  if (state === "awaiting_outcome") return "submitted and waiting on the outcome";
  return `in ${stageLabel(stageOfState(state))}`;
}

/** A closed RFP's outcome word alone ("Won", "Lost", "Not pursued"), or null while it is open. */
export function closedHow(state: string | null | undefined): string | null {
  const how = state ? CLOSED_HOW[state] : undefined;
  return how ? how.charAt(0).toUpperCase() + how.slice(1) : null;
}

/** An enum value's label set inside a sentence: "no award" after a colon reads "No award", mid-sentence "white glove". */
export function labelInSentence(value: string | null | undefined, labeller: (v: string) => string = label): string {
  const l = value ? labeller(value) : label(value);
  // Keep a leading acronym or camel-cased name as it is ("TSI Canada", "OpenAI", "DebtNext").
  return /^[A-Z]{2}|^[A-Z][a-z]*[A-Z]/.test(l) ? l : l.charAt(0).toLowerCase() + l.slice(1);
}

/** How a closed RFP ended, in one word ("Lost", not "Lost closed"). */
export const endedWord = (state: string): string => closedHow(state) ?? label(state);

/** The state pill's word as plain text: the stage, or how a closed RFP ended. */
export const lifecycleWord = (state: string): string => (state.endsWith("_closed") ? endedWord(state) : stageLabel(stageOfState(state)));

/**
 * D-437: a stage as the RFP header names it, standing alone ("Draft", "Plan & assign", "Submitted",
 * "Closed (won)"). Activity's stage sub-line and the stage refusals use it.
 */
export function stageWord(state: string | null | undefined): string {
  if (!state) return "Unknown";
  if (CLOSED_HOW[state]) return `Closed (${CLOSED_HOW[state]})`;
  if (state === "submitted" || state === "awaiting_outcome") return "Submitted";
  return stageLabel(stageOfState(state));
}

/**
 * The two ends of a stage move in the header's words. Two steps inside one stage ("Plan & assign" both
 * times) read by their own labels instead, so the line never says the same word twice. Null when the
 * stage did not change (a re-authorization from Submit to Submit prints no line).
 */
export function stageMoveWords(from: string | null | undefined, to: string | null | undefined): { from: string; to: string } | null {
  if (!from || !to || from === to) return null;
  const [a, b] = [stageWord(from), stageWord(to)];
  return a === b ? { from: label(from), to: label(to) } : { from: a, to: b };
}
