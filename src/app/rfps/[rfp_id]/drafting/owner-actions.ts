"use server";

import { count } from "@/lib/format/count";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import type { Me } from "@/lib/auth/accounts";
import { acting, me, writer } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { gateway } from "@/lib/ai-gateway/index";
import { assignQuestionOwners, undoOwnerBatch, type OwnerScope } from "@/lib/write/owners";
import { startStep } from "@/lib/chain/steps";

export interface OwnerActionResult {
  ok: boolean;
  message: string;
  /** The batch, for Undo. */
  batch?: string;
}

// "Mine" counts, the Today queue and the rail all read the owner, so the whole RFP refreshes.
function refresh(rfp_id: string) {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  revalidatePath("/today");
}

function nameOf(owner_id: string | null, who: Me): string {
  if (!owner_id) return "nobody";
  const roster = new Map(getDb().select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  return owner_id === who.actorId || owner_id === who.personId ? "you" : actorName(owner_id, roster);
}

async function assign(rfp_id: string, scope: OwnerScope, owner_id: string | null, reason?: string): Promise<OwnerActionResult> {
  const result = assignQuestionOwners(getDb(), { rfp_id, scope, owner_id, actor_id: await acting(), reason });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  const what = scope.kind === "questions" && result.changed === 1 ? "this question" : count(result.changed, "question");
  const kept = result.unchanged ? ` ${count(result.unchanged, "question")} already had that owner.` : "";
  return { ok: true, message: owner_id ? `Assigned ${what} to ${nameOf(owner_id, await me())}.${kept}` : `Cleared the owner of ${what}.`, batch: result.correlation_id };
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
  const scope: OwnerScope | null = group === "unassigned" ? { kind: "unassigned" } : group === "all" ? { kind: "all" } : group.startsWith("section:") ? { kind: "section", section: group.slice(8) } : null;
  if (!scope) return { ok: false, message: "Choose which questions." };
  return assign(rfp_id, scope, owner_id, String(formData.get("reason") ?? ""));
}

/** Undo for a bulk assign: the questions go back to who had them. */
export async function undoOwnerGroup(rfp_id: string, batch: string): Promise<OwnerActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const result = undoOwnerBatch(getDb(), { rfp_id, correlation_id: batch, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: `Put ${count(result.changed, "question")} back with ${result.changed === 1 ? "its" : "their"} previous owner.` };
}

/** "Fill from domain owners". Never overwrites an owner a person chose. A background job (D-067). */
export async function fillOwnersFromDomains(rfp_id: string): Promise<OwnerActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  // The fill acts for whoever pressed it (WO-ask step 0a).
  const r = startStep(getDb(), gateway, rfp_id, "owner_fill", { actor_id: gate.me.actorId });
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
}
