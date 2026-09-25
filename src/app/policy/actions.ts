"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { superAdmin } from "@/lib/shell/me";
import { approvePolicy, changePolicy, resetPolicy } from "@/lib/policy/values";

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
