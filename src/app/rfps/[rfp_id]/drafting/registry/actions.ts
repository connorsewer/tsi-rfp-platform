"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { adoptProposal, dismissProposal } from "@/lib/facts/proposals";
import { changeFactValue, confirmFact, setFactOwner } from "@/lib/facts/stewardship";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { adminRefusal } from "@/lib/shell/admin-gate";

/**
 * D-100. Keeping the registry true: who owns each fact, the owner saying it still holds, a new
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
  const refused = await adminRefusal();
  if (refused) return refused;
  return done(confirmFact(getDb(), { fact_id, actor_id: DEMO_ACTOR_ID }));
}

export async function setFactOwnerAct(input: { fact_id: string; owner_id: string | null; backup_id: string | null; review_every_days: number }): Promise<FactActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return done(setFactOwner(getDb(), { ...input, actor_id: DEMO_ACTOR_ID }));
}

export async function changeFactValueAct(input: { fact_id: string; value_text: string; where: string }): Promise<FactActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return done(changeFactValue(getDb(), { ...input, actor_id: DEMO_ACTOR_ID }));
}

export async function adoptProposalAct(input: { key: string; label: string; value_text: string; where: string; owner_id: string | null }): Promise<FactActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return done(adoptProposal(getDb(), { ...input, actor_id: DEMO_ACTOR_ID }));
}

export async function dismissProposalAct(key: string): Promise<FactActionResult> {
  const refused = await adminRefusal();
  if (refused) return refused;
  return done(dismissProposal(getDb(), { key, actor_id: DEMO_ACTOR_ID }));
}
