"use server";

import { serverAction } from "@/lib/actions/server";
import { NEVER_VALUE } from "@/lib/facts/terms";

/**
 * D-101. Keeping the registry true: who owns each fact, the owner saying it still holds, a new
 * value for a fact added here, facts added from what the library states, and a steward's answer to
 * a request. Each act is defined once (`lib/facts/registry-actions.ts`, `lib/facts/fact-home.ts`);
 * these keep the arguments the pages hand over and turn them into the definition's input.
 */

/** Library › Facts and Draft › Facts registry: "Confirm still true", today; Library › Facts's Last checked picker, on the day picked (D-534). */
export const confirmFactAct = serverAction("fact_confirm", (fact_id: string, on?: string) => ({ fact_id, on: on ?? null }));

/** The owner form: an empty owner or backup is nobody. */
/** D-576: null days is Never, sent as "never", since a null in the act keeps the cycle it has. */
const everyIn = (days: number | null) => (days === null ? NEVER_VALUE : days);
export const setFactOwnerAct = serverAction("fact_set_owner", (input: { fact_id: string; owner_id: string | null; backup_id: string | null; review_every_days: number | null }) => ({ fact_id: input.fact_id, owner_id: input.owner_id ?? "none", backup_id: input.backup_id ?? "none", review_every_days: everyIn(input.review_every_days) }));
export const setFactWriterAct = serverAction("fact_set_writer", (fact_id: string, writer_id: string | null) => ({ fact_id, writer_id }));

/** D-534: Library › Facts's Owner and Cycle pickers change one thing each; what the input leaves out keeps what it is. */
export const setFactKeepingAct = serverAction("fact_set_owner", (input: { fact_id: string; owner_id?: string | null; review_every_days?: number | null; valid_through?: string | null }) => ({
  fact_id: input.fact_id,
  owner_id: input.owner_id === undefined ? null : (input.owner_id ?? "none"),
  backup_id: null,
  review_every_days: input.review_every_days === undefined ? null : everyIn(input.review_every_days),
  valid_through: input.valid_through === undefined ? null : (input.valid_through ?? "none"),
}));

/** "Change value", for a fact added in the app. */
export const changeFactValueAct = serverAction("fact_change_value", (input: { fact_id: string; value_text: string; where: string }) => ({ fact_id: input.fact_id, value_text: input.value_text, where: input.where }));

/** D-213: "Rename or change unit". An empty unit clears it. */
export const setFactDetailsAct = serverAction("fact_set_details", (input: { fact_id: string; label?: string; unit?: string | null }) => ({ fact_id: input.fact_id, label: input.label ?? null, unit: input.unit === undefined ? null : input.unit || "none" }));

/** "Add as fact", from a figure the library states often. */
export const adoptProposalAct = serverAction("fact_adopt_proposal", (input: { key: string; label: string; value_text: string; where: string; owner_id: string | null }) => ({ key: input.key, label: input.label, value_text: input.value_text, where: input.where, owner_id: input.owner_id }));

/** "Dismiss": the figure is never proposed again. */
export const dismissProposalAct = serverAction("fact_dismiss_proposal", (key: string) => ({ key }));

/** Writer view W2: the steward applies a value someone asked for from an answer edit, or closes the request. */
/** D-513: the toast's Undo after an answer. */
export const undoFactAnswerAct = serverAction("fact_request_undo", (batch: string) => ({ batch }));
export const decideFactRequestAct = serverAction("fact_request_decide", (request_id: string, decision: "apply" | "dismiss", value_text?: string | null, vouched?: boolean) => ({ request_id, decision, value_text: value_text ?? null, vouched: vouched ?? null }));

/** Writer view W2: a fact's value for one RFP, line of business or company (D-547) goes back to the registry's. */
export const removeFactValueAct = serverAction("fact_value_remove", (fact_id: string, scope: "rfp" | "line_of_business" | "entity", scope_id: string) => ({ fact_id, scope, scope_id }));
