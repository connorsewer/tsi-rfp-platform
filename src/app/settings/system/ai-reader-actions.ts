"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { setAiReader, type AiReaderMode } from "@/lib/library/ai-reader-switch";
import { superAdmin } from "@/lib/shell/me";

/** D-552. A super admin chooses who the AI reader of proposals TSI sent reads for. */
export async function setAiReaderAction(mode: AiReaderMode): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const r = setAiReader(getDb(), { mode, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/settings/system");
  return r;
}
