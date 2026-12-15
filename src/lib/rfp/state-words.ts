import { label } from "@/lib/rfp/labels";
import { shownStageOf, stageLabel } from "@/lib/rfp/stages";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";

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
export function rfpIs(state: string | null | undefined, team = teamFeaturesOn()): string {
  if (!state) return "in an unknown state";
  if (CLOSED_HOW[state]) return `closed (${CLOSED_HOW[state]})`;
  if (state === "submitted") return "submitted";
  if (state === "awaiting_outcome") return "submitted and waiting on the outcome";
  return `in ${stageLabel(shownStageOf(state, team))}`;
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
export const lifecycleWord = (state: string, team: boolean): string => (state.endsWith("_closed") ? endedWord(state) : stageLabel(shownStageOf(state, team)));
