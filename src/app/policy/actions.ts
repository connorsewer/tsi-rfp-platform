"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { superAdmin } from "@/lib/shell/me";
import { approvePolicy, changePolicy, resetPolicy } from "@/lib/policy/values";
import { CATEGORY_WORDS, purgeOn, retentionCategory, wouldRemove } from "@/lib/retention/purge";

/** D-090. Approve, change or reset a policy value on /policy. Super admins only. */
type Result = { ok: boolean; message: string; admin?: true };

const done = (r: { ok: boolean; message: string }): Result => {
  if (r.ok) revalidatePath("/", "layout");
  return r;
};

export async function approvePolicyAction(path: string, note: string | null): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(approvePolicy(getDb(), { path, actor_id: gate.me.actorId, note }));
}

export async function changePolicyAction(path: string, value: unknown, note: string | null): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(changePolicy(getDb(), { path, value, actor_id: gate.me.actorId, note }));
}

export async function resetPolicyAction(path: string): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  return done(resetPolicy(getDb(), { path, actor_id: gate.me.actorId }));
}

/**
 * D-255. Before a super admin approves or changes a retention value: what the next purge would
 * delete at that many days, and whether the purge runs on this server. Counts only.
 */
export async function retentionPreviewAction(path: string, days: number): Promise<{ ok: true; message: string; count: number; what: string; on: boolean } | { ok: false; message: string }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const c = retentionCategory(path);
  if (!c || !Number.isFinite(days) || days < 0) return { ok: false, message: "That is not a retention value." };
  // A cutoff past a century back counts nothing anyway, and a far larger one is no valid date.
  const count = wouldRemove(getDb(), c, Math.min(days, 36_500));
  return { ok: true, message: `${count} ${CATEGORY_WORDS[c]} past ${days} days.`, count, what: CATEGORY_WORDS[c], on: purgeOn() };
}
