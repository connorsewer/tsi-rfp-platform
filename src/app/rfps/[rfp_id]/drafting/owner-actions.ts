"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { gateway } from "@/lib/ai-gateway/index";
import { assignQuestionOwners, type OwnerScope } from "@/lib/write/owners";
import { startStep } from "@/lib/chain/steps";

export interface OwnerActionResult {
  ok: boolean;
  message: string;
}

// "Mine" counts, the Today queue and the rail all read the owner, so the whole RFP refreshes.
function refresh(rfp_id: string) {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  revalidatePath("/today");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function nameOf(owner_id: string | null): string {
  if (!owner_id) return "nobody";
  const roster = new Map(getDb().select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  return owner_id === DEMO_ACTOR_ID ? "you" : actorName(owner_id, roster);
}

function assign(rfp_id: string, scope: OwnerScope, owner_id: string | null, reason?: string): OwnerActionResult {
  const result = assignQuestionOwners(getDb(), { rfp_id, scope, owner_id, actor_id: DEMO_ACTOR_ID, reason });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  const what = scope.kind === "questions" && result.changed === 1 ? "this question" : plural(result.changed, "question");
  const kept = result.unchanged ? ` ${plural(result.unchanged, "question")} already had that owner.` : "";
  return { ok: true, message: owner_id ? `Assigned ${what} to ${nameOf(owner_id)}.${kept}` : `Cleared the owner of ${what}.` };
}

/** The owner picker on the selected answer. */
export async function assignQuestionOwner(rfp_id: string, requirement_id: string, input: { owner_id: string | null; reason?: string }): Promise<OwnerActionResult> {
  return assign(rfp_id, { kind: "questions", requirement_ids: [requirement_id] }, input.owner_id, input.reason);
}

/** The bulk act: a whole section, or every question without an owner, to one person. */
export async function assignOwnerGroup(rfp_id: string, formData: FormData): Promise<OwnerActionResult> {
  const group = String(formData.get("group") ?? "");
  const owner_id = String(formData.get("owner_id") ?? "").trim();
  if (!owner_id) return { ok: false, message: "Choose a person." };
  const scope: OwnerScope | null = group === "unassigned" ? { kind: "unassigned" } : group.startsWith("section:") ? { kind: "section", section: group.slice(8) } : null;
  if (!scope) return { ok: false, message: "Choose which questions." };
  return assign(rfp_id, scope, owner_id, String(formData.get("reason") ?? ""));
}

/** "Fill from domain owners". Never overwrites an owner a person chose. A background job (D-067). */
export async function fillOwnersFromDomains(rfp_id: string): Promise<OwnerActionResult> {
  const r = startStep(getDb(), gateway, rfp_id, "owner_fill");
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
}
