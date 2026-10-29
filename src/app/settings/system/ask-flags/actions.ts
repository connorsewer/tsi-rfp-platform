"use server";

import { revalidatePath } from "next/cache";
import { ASK_FLAG_LABEL } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { labelFlag } from "@/lib/ask/turn-flags";
import { superAdmin } from "@/lib/shell/me";

type Result = { ok: boolean; message: string };

/** A super admin's call on a flagged answer: a real miss, fine, or (`open`) not looked at after all. */
export async function labelFlagAction(fd: FormData): Promise<Result> {
  const gate = await superAdmin();
  if (!gate.ok) return { ok: false, message: gate.message };
  const label = String(fd.get("label") ?? "");
  if (label !== "open" && !(ASK_FLAG_LABEL as readonly string[]).includes(label)) return { ok: false, message: "Choose real miss, fine or open." };
  const done = labelFlag(getDb(), { actor_id: gate.me.actorId }, String(fd.get("turn_id") ?? ""), label === "open" ? null : (label as (typeof ASK_FLAG_LABEL)[number]));
  revalidatePath("/settings/system/ask-flags");
  return done.ok
    ? {
        ok: true,
        message: label === "miss" ? "Marked as a real miss." : label === "fine" ? "Marked as fine." : "Put back to look at.",
      }
    : { ok: false, message: done.message };
}
