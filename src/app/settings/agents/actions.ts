"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { createAgentKey, revokeAgentKey } from "@/lib/agent/keys";
import { decideRequest } from "@/lib/agent/requests";
import type { OpKind } from "@/lib/agent/ops";
import { acting } from "@/lib/shell/me";

export type KeyActionResult = { ok: true; key: string; name: string } | { ok: false; error: string };

/** D-079. Makes an agent key. The key is returned once and never stored. */
export async function createKeyAction(formData: FormData): Promise<KeyActionResult> {
  const lanes = formData.getAll("lanes").map(String) as OpKind[];
  const result = createAgentKey(getDb(), {
    name: String(formData.get("name") ?? ""),
    on_behalf_of: (await acting()),
    lanes,
    daily_cap_usd: Number(formData.get("cap") ?? "1"),
    days: Number(formData.get("days") ?? "7"),
    created_by: (await acting()),
  });
  revalidatePath("/settings/agents");
  return result.ok ? { ok: true, key: result.key, name: result.row.name } : { ok: false, error: result.error };
}

export async function revokeKeyAction(key_id: string): Promise<{ ok: boolean; message: string }> {
  const done = revokeAgentKey(getDb(), key_id, (await acting()));
  revalidatePath("/settings/agents");
  return done ? { ok: true, message: "Revoked. The agent can't connect with that key any more." } : { ok: false, message: "That key is already revoked." };
}

/** A person closes an agent's request: approve its answers, mark it done, or decline it. */
export async function decideRequestAction(input: { request_id: string; decision: "approve" | "done" | "decline"; note?: string }): Promise<{ ok: boolean; message: string }> {
  const result = decideRequest(getDb(), { ...input, actor_id: (await acting()) });
  revalidatePath("/settings/agents");
  revalidatePath("/today");
  if (!result.ok) return { ok: false, message: result.error };
  if (input.decision === "decline") return { ok: true, message: "Declined. The agent sees that when it checks its requests." };
  if (input.decision === "done") return { ok: true, message: "Marked done." };
  const skipped = result.skipped.length ? ` ${result.skipped.length} couldn't be approved: ${result.skipped[0].error}` : "";
  return { ok: true, message: `Approved ${result.approved} ${result.approved === 1 ? "answer" : "answers"}.${skipped}` };
}
