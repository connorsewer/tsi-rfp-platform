"use server";

import { serverAction } from "@/lib/actions/server";
import { cleanLine } from "@/lib/shell/clean-text";

/**
 * The RFP list's and an RFP header's buttons, and Today's owner, deadline and CRM forms. Each act
 * is defined once in `lib/rfp/work-actions.ts`; these keep the
 * arguments the page hands over and turn them into the definition's input.
 */

export interface CreateRfpResult {
  ok: boolean;
  error?: string;
  message?: string;
  rfp_id?: string;
}

export interface AssignOwnerResult {
  ok: boolean;
  error?: string;
  message?: string;
}

const f = (formData: FormData, k: string) => String(formData.get(k) ?? "");
/** A field the form may leave out: left out, it stays as it is. */
const maybe = (formData: FormData, k: string) => (formData.has(k) ? f(formData, k) : undefined);
const list = (formData: FormData, k: string) => (formData.has(k) ? f(formData, k).split(",").map((x) => x.trim()).filter(Boolean) : undefined);

/** Minimal RFP row plus its append-only rfp.created event (AGENTS.md rule 7). */
export const createRfp = serverAction("rfp_create", (formData: FormData) => ({ rfp_name: cleanLine(formData.get("rfp_name")), issuer_name: cleanLine(formData.get("issuer_name")), line_of_business: f(formData, "line_of_business"), entity: f(formData, "entity"), submission_deadline: f(formData, "submission_deadline").trim(), submission_timezone: f(formData, "submission_timezone").trim() }));

/** WO item 5: the owner form on the RFP header and Today. Blank keeps, "none" clears. */
export const assignOwner = serverAction("rfp_assign_owner", (formData: FormData) => ({ rfp_id: f(formData, "rfp_id"), owner_id: f(formData, "opportunity_owner_id").trim(), lead_id: f(formData, "rfp_lead_id").trim(), writer_id: f(formData, "writer_id").trim() }));

/** D-213: the handoff card's next step. A null line takes the person's off; an empty due day is none. */
export const setNextStepAction = serverAction("rfp_set_next_step", (rfp_id: string, input: { text: string | null; due?: string }) => ({ rfp_id, text: input.text, due: input.text === null ? null : input.due || "none" }));

/** The RFP's name, issuer, solicitation number, line, entity, dates and the fields that came from the CRM, fixed from the header. */
export const saveRfpDetails = serverAction("rfp_save_details", (formData: FormData) => ({ rfp_id: f(formData, "rfp_id"), rfp_name: f(formData, "rfp_name"), issuer_name: f(formData, "issuer_name"), client_short_name: maybe(formData, "client_short_name"), solicitation_number: f(formData, "solicitation_number"), line_of_business: f(formData, "line_of_business"), entity: f(formData, "entity"), submission_deadline: f(formData, "submission_deadline"), submission_timezone: f(formData, "submission_timezone"), questions_deadline: f(formData, "questions_deadline"), rfx_type: f(formData, "rfx_type"), account_type: maybe(formData, "account_type"), estimated_annual_value: maybe(formData, "estimated_annual_value"), estimated_total_value: maybe(formData, "estimated_total_value"), strategic_value: maybe(formData, "strategic_value"), complexity: maybe(formData, "complexity"), service_scope: list(formData, "service_scope"), proposal_writer_ids: list(formData, "proposal_writer_ids"), submission_method: list(formData, "submission_method") }));

/** Close an RFP by hand: withdrew, cancelled, duplicate. */
export const closeRfpAction = serverAction("rfp_close", (formData: FormData) => ({ rfp_id: f(formData, "rfp_id"), reason: f(formData, "reason"), note: f(formData, "note"), keep_rfp_id: f(formData, "keep_rfp_id") || null }));

export const reopenRfpAction = serverAction("rfp_reopen", (formData: FormData) => ({ rfp_id: f(formData, "rfp_id") }));

/** D-088: the deadline passed; a person says whether it went out, was withdrawn or never bid. */
export const settlePastDeadlineAction = serverAction("rfp_settle_past_deadline", (formData: FormData) => ({ rfp_id: f(formData, "rfp_id"), choice: f(formData, "choice"), note: f(formData, "note") }));

/** D-148. Any writer answers: it's the person working the RFP who knows whether the record is theirs. */
export const decideCrmMatchAction = serverAction("crm_match_decide", (formData: FormData) => ({ zoho_record_id: f(formData, "zoho_record_id"), rfp_id: f(formData, "rfp_id"), same: f(formData, "choice") === "same" ? true : f(formData, "choice") === "different" ? false : undefined }));
