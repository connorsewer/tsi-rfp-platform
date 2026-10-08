"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { adoptProposal, dismissProposal } from "@/lib/facts/proposals";
import { changeFactValue, confirmFact, setFactOwner } from "@/lib/facts/stewardship";
import { superAdmin } from "@/lib/shell/me";
import { serverAction } from "@/lib/actions/server";

/**
 * D-101. Keeping the registry true: who owns each fact, the owner saying it still holds, a new
 * value for a fact added here, and facts added from what the library states. Super-admin edits:
 * the number check reads these values in every answer.
 */

export interface FactActionResult {
  ok: boolean;
  message: string;
  admin?: true;
}

const done = (r: { ok: boolean; message: string }): FactActionResult => {
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.message };
};

export async function confirmFactAct(fact_id: string): Promise<FactActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(confirmFact(getDb(), { fact_id, actor_id: gate.me.actorId }));
}

export async function setFactOwnerAct(input: { fact_id: string; owner_id: string | null; backup_id: string | null; review_every_days: number }): Promise<FactActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(setFactOwner(getDb(), { ...input, actor_id: gate.me.actorId }));
}

export async function changeFactValueAct(input: { fact_id: string; value_text: string; where: string }): Promise<FactActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(changeFactValue(getDb(), { ...input, actor_id: gate.me.actorId }));
}

export async function adoptProposalAct(input: { key: string; label: string; value_text: string; where: string; owner_id: string | null }): Promise<FactActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(adoptProposal(getDb(), { ...input, actor_id: gate.me.actorId }));
}

export async function dismissProposalAct(key: string): Promise<FactActionResult> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(dismissProposal(getDb(), { key, actor_id: gate.me.actorId }));
}

/** Writer view W2: the steward applies a value someone asked for from an answer edit, or closes the request. */
export const decideFactRequestAct = serverAction("fact_request_decide", (request_id: string, decision: "apply" | "dismiss") => ({ request_id, decision }));

/** Writer view W2: a fact's value for one RFP or line of business goes back to the registry's. */
export const removeFactValueAct = serverAction("fact_value_remove", (fact_id: string, scope: "rfp" | "line_of_business", scope_id: string) => ({ fact_id, scope, scope_id }));
