"use server";

import { revalidatePath } from "next/cache";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { ASK_PARTS, editAsks, markAsk, startAsksCheck, undoAsksEdit, type AskPart } from "@/lib/export/proposal/asks";
import { confirmLetterWords, confirmSummaryWords } from "@/lib/export/proposal/build";
import { writer } from "@/lib/shell/me";
import { hiddenRfp } from "@/lib/shell/missing";
import type { ChangedChoices } from "@/lib/export/proposal/changed";
import type { FormatChange } from "@/components/write/document-format";

/** D-177. Keeps what a person changed on Draft › Proposal, and only that (D-265); the next download uses it. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const saveProposalAct = serverAction("proposal_save_choices", (rfp_id: string, choices: ChangedChoices) => ({ rfp_id, template: choices.template ?? null, cover: choices.cover ?? null, lockup: choices.lockup ?? null, answers: choices.answers ?? null, fields: choices.fields ?? null, summary_on: choices.summary?.on ?? null, summary_pages: choices.summary ? (choices.summary.pages ?? 0) : null }));

/** D-575. The RFP's document format (font, smallest size), set at once with the toast's Undo. Defined once in `lib/response/format-actions.ts`. */
export const setFormatAct = serverAction("set_document_format", (rfp_id: string, c: FormatChange) => ({ rfp_id, reset: c.reset ?? null, font: c.font ?? null, size_pt: c.size_pt ?? null, size_scope: c.size_scope ?? null, line_spacing: c.line_spacing ?? null, margins_in: c.margins_in ?? null }));
export const undoFormatAct = serverAction("set_document_format_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-583. The RFP's type from the Cover: the details act with only the type, so every other detail stays as it is. Toast Undo puts it back. */
export const setRfxTypeAct = serverAction("rfp_save_details", (rfp_id: string, rfx_type: string) => ({ rfp_id, rfx_type }));
/** D-659. The client's short name from the Cover, by the same act with only the name. */
export const setShortNameAct = serverAction("rfp_save_details", (rfp_id: string, client_short_name: string) => ({ rfp_id, client_short_name }));
/** Takes back either save, from its toast. */
export const undoDetailsAct = serverAction("rfp_save_details_undo", (rfp_id: string, undo_id: string) => ({ rfp_id, undo_id }));

/** D-265. The summary page drafted again from the answers, charged to the person. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const redraftSummaryAct = serverAction("proposal_summary_redraft", (rfp_id: string) => ({ rfp_id }));

/** D-265. A person keeps Signet's draft of the summary as it stands, so it is theirs. A person's word, so Ask has no way to it. */
export async function confirmSummaryWordsAction(rfp_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  if (hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: "That RFP cannot be found." };
  const r = confirmSummaryWords(db, { rfp_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}/drafting/proposal`);
  return r;
}

/** D-414. The letter's body drafted again from the answers, charged to the person. Defined once in `lib/export/proposal/proposal-actions.ts`. */
export const redraftLetterAct = serverAction("proposal_letter_redraft", (rfp_id: string) => ({ rfp_id }));

/** D-414. A person keeps Signet's letter as it stands, so it is theirs. A person's word, so Ask has no way to it. */
export async function confirmLetterWordsAction(rfp_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const db = getDb();
  if (hiddenRfp(db, rfp_id, gate.me.actorId)) return { ok: false, message: "That RFP cannot be found." };
  const r = confirmLetterWords(db, { rfp_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(`/rfps/${rfp_id}/drafting/proposal`);
  return r;
}

const PROPOSAL = (rfp_id: string) => `/rfps/${rfp_id}/drafting/proposal`;
const isPart = (p: string): p is AskPart => (ASK_PARTS as readonly string[]).includes(p);

/** D-269. Check now: Signet reads what the RFP asks the letter or summary for and checks the saved words against it, charged to the person. */
export async function checkAsksAction(rfp_id: string, part: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  if (!isPart(part)) return { ok: false, message: "That part of the proposal is not one Signet checks." };
  const db = getDb();
  if (await allowanceUsedUp(db, gate.me.actorId)) return { ok: false, message: "Your AI allowance is used up for now, so nothing was started." };
  const r = startAsksCheck(db, (await import("@/lib/ai-gateway/index")).gateway, { rfp_id, part, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(PROPOSAL(rfp_id));
  return r;
}

/** D-269. A person's word on one ask (done in Word, or a commitment checked), or taking it back. AI never confirms, so Ask has no way to it. */
export async function markAskAction(rfp_id: string, part: string, ask_id: string, kind: "done_in_word" | "confirmed" | "cleared"): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  if (!isPart(part)) return { ok: false, message: "That part of the proposal is not one Signet checks." };
  const r = markAsk(getDb(), { rfp_id, part, ask_id, kind, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(PROPOSAL(rfp_id));
  return r;
}

/** D-269. A person's own list of what the RFP asks a part for, replacing Signet's split; and its Undo. */
export async function editAsksAction(rfp_id: string, part: string, lines: { id: string | null; words: string }[]): Promise<{ ok: boolean; message: string; event_id?: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  if (!isPart(part)) return { ok: false, message: "That part of the proposal is not one Signet checks." };
  const r = editAsks(getDb(), { rfp_id, part, lines: Array.isArray(lines) ? lines.slice(0, 40) : [], actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(PROPOSAL(rfp_id));
  return r;
}

export async function undoAsksEditAction(rfp_id: string, event_id: string): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const r = undoAsksEdit(getDb(), { rfp_id, event_id, actor_id: gate.me.actorId });
  if (r.ok) revalidatePath(PROPOSAL(rfp_id));
  return r;
}
