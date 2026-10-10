"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { createAgentKey, lanesProblem, mayRevoke, revokeAgentKey, updateAgentKey, type KeyChanges } from "@/lib/agent/keys";
import { agent_keys } from "@/lib/domain/schema";
import { decideRequest } from "@/lib/agent/requests";
import { actRequestGate, pressActRequest } from "@/lib/agent/acts";
import { principalFromRequest } from "@/lib/actions/server";
import type { OpKind } from "@/lib/agent/ops";
import type { Playbook } from "@/lib/agent/playbooks";
import { removeHook, removeRoutine, sendTest, setHook, setRoutine } from "@/lib/agent/routines";
import { acting, operator, superAdmin, writer } from "@/lib/shell/me";

export type KeyActionResult = { ok: true; key: string; name: string } | { ok: false; error: string };

/**
 * D-079. Makes an agent key for the person making it. The key is returned once and never stored.
 * G-04: lanes above read are a super admin's to grant (G-08: the operator's); a writer makes a read-only key.
 */
export async function createKeyAction(formData: FormData): Promise<KeyActionResult> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, error: gate.message };
  const lanes = formData.getAll("lanes").map(String) as OpKind[];
  const refused = lanesProblem(lanes, (await operator()).ok);
  if (refused) return { ok: false, error: refused };
  const result = createAgentKey(getDb(), {
    name: String(formData.get("name") ?? ""),
    on_behalf_of: gate.me.actorId,
    lanes,
    daily_cap_usd: Number(formData.get("cap") ?? "1"),
    days: Number(formData.get("days") ?? "7"),
    created_by: gate.me.actorId,
  });
  revalidatePath("/settings/agents");
  return result.ok ? { ok: true, key: result.key, name: result.row.name } : { ok: false, error: result.error };
}

/** G-04. A person revokes their own keys; a super admin revokes anyone's. */
export async function revokeKeyAction(key_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const db = getDb();
  const row = db.select().from(agent_keys).where(eq(agent_keys.key_id, key_id)).get();
  if (!row) return { ok: false, message: "That key doesn't exist." };
  if (!mayRevoke(row, { actor_id: gate.me.actorId, super_admin: (await superAdmin()).ok })) return { ok: false, message: "That key acts for someone else. Ask them or a super admin to revoke it." };
  const done = revokeAgentKey(db, key_id, gate.me.actorId);
  revalidatePath("/settings/agents");
  return done ? { ok: true, message: "Revoked. The agent can't connect with that key any more." } : { ok: false, message: "That key is already revoked." };
}

const CHANGE_WORD: Record<keyof KeyChanges, string> = { name: "name", lanes: "lanes", daily_cap_usd: "daily cap", expires_at: "expiry" };
const list = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/**
 * D-113 (AE-4). A super admin changes a live key's name, lanes, daily cap or expiry. A key is a
 * credential, so this is a super admin's alone (G-08: the operator's). The secret is never sent back.
 */
export async function updateKeyAction(input: { key_id: string; name?: string; lanes?: string[]; daily_cap_usd?: number; days?: number }): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const result = updateAgentKey(getDb(), { key_id: input.key_id, name: input.name, lanes: input.lanes, daily_cap_usd: input.daily_cap_usd, days: input.days, actor_id: gate.me.actorId });
  revalidatePath("/settings/agents");
  if (!result.ok) return { ok: false, message: result.error };
  const moved = (Object.keys(result.changes) as (keyof KeyChanges)[]).map((k) => CHANGE_WORD[k]);
  return { ok: true, message: moved.length ? `Changed the ${list(moved)} of ${result.row.name}.` : "Nothing to change." };
}

/**
 * A person closes an agent's request: approve its answers, mark it done, or decline it. An act
 * request's card is pressed here too (D-189): as the person at the button, gated as its act needs.
 */
export async function decideRequestAction(input: { request_id: string; decision: "approve" | "done" | "decline" | "press"; note?: string }): Promise<{ ok: boolean; message: string }> {
  if (input.decision === "press") {
    const db = getDb();
    const who = await principalFromRequest(actRequestGate(db, input.request_id), "agent-request");
    if (!who.ok) return { ok: false, message: who.message };
    const pressed = await pressActRequest(db, who.principal, input.request_id);
    revalidatePath("/settings/agents");
    revalidatePath("/today");
    if (!pressed.ok) return { ok: false, message: pressed.message };
    for (const path of pressed.refresh) revalidatePath(path, "layout");
    return { ok: true, message: pressed.message };
  }
  const result = decideRequest(getDb(), { request_id: input.request_id, decision: input.decision, note: input.note, actor_id: (await acting()) });
  revalidatePath("/settings/agents");
  revalidatePath("/today");
  if (!result.ok) return { ok: false, message: result.error };
  if (input.decision === "decline") return { ok: true, message: "Declined. The agent sees that when it checks its requests." };
  if (input.decision === "done") return { ok: true, message: "Marked done." };
  const skipped = result.skipped.length ? ` ${result.skipped.length} couldn't be approved: ${result.skipped[0].error}` : "";
  return { ok: true, message: `Approved ${result.approved} ${result.approved === 1 ? "answer" : "answers"}.${skipped}` };
}

// ---------------------------------------------------------------- routines (D-103)
// A wake address is credential-like and posts off the site, so it is the operator's (G-08); routines,
// which only pick a playbook for an address already set, stay a super admin's.

type Result = { ok: boolean; message: string; secret?: string | null };

export async function setHookAction(input: { key_id: string; url: string; format: "signed_json" | "claude_routine"; token?: string }): Promise<Result> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const res = setHook(getDb(), { ...input, actor_id: gate.me.actorId });
  revalidatePath("/settings/agents");
  if (!res.ok) return { ok: false, message: res.error };
  return { ok: true, message: "Saved. Send a test to check it.", secret: res.secret };
}

export async function removeHookAction(key_id: string): Promise<Result> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const done = removeHook(getDb(), key_id, gate.me.actorId);
  revalidatePath("/settings/agents");
  return done ? { ok: true, message: "Removed. Nothing will wake this agent." } : { ok: false, message: "There was no address to remove." };
}

export async function testHookAction(key_id: string): Promise<Result> {
  const gate = await operator();
  if (!gate.ok) return gate;
  const res = sendTest(getDb(), key_id);
  revalidatePath("/settings/agents");
  return res.ok ? { ok: true, message: "Test queued. It goes out within a minute." } : { ok: false, message: res.error ?? "Couldn't queue a test." };
}

export async function setRoutineAction(input: { key_id: string; playbook: Playbook; on: boolean; at_time?: string; days?: number[] }): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const db = getDb();
  if (!input.on) {
    removeRoutine(db, input.key_id, input.playbook, gate.me.actorId);
    revalidatePath("/settings/agents");
    return { ok: true, message: "Turned off." };
  }
  const res = setRoutine(db, { key_id: input.key_id, playbook: input.playbook, at_time: input.at_time, days: input.days, actor_id: gate.me.actorId });
  revalidatePath("/settings/agents");
  return res.ok ? { ok: true, message: "Saved." } : { ok: false, message: res.error };
}
