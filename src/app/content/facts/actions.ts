"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { addFact } from "@/lib/facts/stewardship";
import { writer } from "@/lib/shell/me";

type Result = { ok: boolean; message: string; admin?: true };

/**
 * D-303. Library › Facts: "Add a fact" for a fact the library doesn't state as a figure yet (a
 * founding year, a report's date). A person's word on TSI's record, under their name; anyone who edits
 * adds one (D-536). Ask has no act for it (parity `ASK_EXCLUDED`). Every draft's number check reads it from now on; library answers link
 * to it when the facts check next reads them.
 */
export async function addFactAction(input: { label: string; value_text: string; unit: string; where: string; owner_id: string | null }): Promise<Result> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = addFact(getDb(), { label: input.label, value_text: input.value_text, unit: input.unit.trim() || null, where: input.where, owner_id: input.owner_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath("/", "layout");
  return { ok: r.ok, message: r.ok ? `${r.message} Every draft's number check reads it from now on.` : r.message };
}
