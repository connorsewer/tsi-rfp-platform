"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { confirmSummaryWords } from "@/lib/export/proposal/build";
import { writer } from "@/lib/shell/me";
import type { ChangedChoices } from "@/lib/export/proposal/changed";

/** D-177. Keeps what a person changed on Draft › Proposal, and only that (D-265); the next download uses it. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const saveProposalAct = serverAction("proposal_save_choices", (rfp_id: string, choices: ChangedChoices) => ({ rfp_id, template: choices.template ?? null, cover: choices.cover ?? null, lockup: choices.lockup ?? null, answers: choices.answers ?? null, fields: choices.fields ?? null, summary_on: choices.summary?.on ?? null, summary_pages: choices.summary ? (choices.summary.pages ?? 0) : null }));

/** D-265. The summary page drafted again from the answers, charged to the person. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const redraftSummaryAct = serverAction("proposal_summary_redraft", (rfp_id: string) => ({ rfp_id }));

/** D-265. A person keeps Signet's draft of the summary as it stands, so it is theirs. A person's word, so Ask has no way to it. */
export async function confirmSummaryWordsAction(rfp_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const r = confirmSummaryWords(getDb(), { rfp_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}/drafting/proposal`);
  return r;
}
