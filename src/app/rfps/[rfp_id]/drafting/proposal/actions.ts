"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { saveProposalSettings, type SavedChoices } from "@/lib/export/proposal/build";
import { writer } from "@/lib/shell/me";

/** D-176. Keeps what a person changed on Draft › Proposal; the next download uses it. */
export async function saveProposalAct(rfp_id: string, choices: SavedChoices): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = saveProposalSettings(getDb(), { rfp_id, actor_id: gate.me.actorId, choices });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}/drafting/proposal`);
  return r;
}
