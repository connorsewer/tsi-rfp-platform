"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { deleteContentItem } from "@/lib/library/delete";
import { deleteRfp } from "@/lib/rfp/delete";
import { adminGateOn } from "@/lib/shell/admin-gate";
import { signInOn } from "@/lib/shell/actor";
import { superAdmin } from "@/lib/shell/me";

type Result = { ok: boolean; message: string; admin?: true };

/**
 * D-145. Deleting is a super admin's act, and a shared site password alone never makes someone
 * one: with sign-in off, it needs the admin password set (and entered) too.
 */
async function deleteGate() {
  if (!signInOn() && !adminGateOn())
    return {
      ok: false as const,
      message: "Deleting needs sign-in on, or an admin password set, so only a super admin can do it.",
    };
  return superAdmin();
}

export async function deleteRfpAction(formData: FormData): Promise<Result> {
  const gate = await deleteGate();
  if (!gate.ok) return gate;
  const r = deleteRfp(getDb(), {
    rfp_id: String(formData.get("rfp_id") ?? ""),
    confirm: String(formData.get("confirm") ?? ""),
    actor_id: gate.me.actorId,
  });
  if (r.ok) revalidatePath("/", "layout");
  return r;
}

export async function deleteContentAction(formData: FormData): Promise<Result> {
  const gate = await deleteGate();
  if (!gate.ok) return gate;
  const r = deleteContentItem(getDb(), {
    content_item_id: String(formData.get("content_item_id") ?? ""),
    confirm: String(formData.get("confirm") ?? ""),
    actor_id: gate.me.actorId,
  });
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.message };
}
