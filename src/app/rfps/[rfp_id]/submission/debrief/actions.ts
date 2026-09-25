"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { gateway } from "@/lib/ai-gateway/index";
import { readLossOnRecord } from "@/lib/outcomes/loss-judge";
import { editDebrief, markAnswer, recordDebrief } from "@/lib/outcomes/outcomes";
import { acting } from "@/lib/shell/me";
import { readOutcomeNotes } from "@/lib/outcomes/notes-reader";
import { plainError } from "@/lib/ai-gateway/plain-error";

export interface DebriefActionResult {
  ok: boolean;
  message: string;
}

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** Post-mortem notes on the latest outcome. */
export async function submitDebrief(rfp_id: string, formData: FormData): Promise<DebriefActionResult> {
  const db = getDb();
  const result = recordDebrief(db, {
    rfp_id,
    what_worked: text(formData, "what_worked"),
    what_to_change: text(formData, "what_to_change"),
    awarded_to: text(formData, "awarded_to"),
    recorded_by: (await acting()),
  });
  if (!result.ok) return { ok: false, message: result.error };
  void readLossOnRecord(db, gateway, rfp_id);
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: "Debrief recorded. The next decision package for this issuer or line of business will show it." };
}

/** Reuse or rework, per approved answer. Library ranking reads it. */
export async function submitAnswerMark(rfp_id: string, formData: FormData): Promise<DebriefActionResult> {
  const mark = text(formData, "mark");
  if (!(E.ANSWER_OUTCOME_MARK as readonly string[]).includes(mark)) return { ok: false, message: "Choose reuse or rework." };
  const result = markAnswer(getDb(), {
    rfp_id,
    requirement_id: text(formData, "requirement_id"),
    mark: mark as (typeof E.ANSWER_OUTCOME_MARK)[number],
    note: text(formData, "note"),
    marked_by: (await acting()),
  });
  if (!result.ok) return { ok: false, message: result.error };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: mark === "reuse" ? "Marked to reuse. Its library sources rank a little higher." : "Marked to rework. Its library sources rank a little lower." };
}

/** Audit AE-2: an earlier debrief's words corrected in place. Who recorded it stays on it. */
export async function editDebriefAction(rfp_id: string, formData: FormData): Promise<DebriefActionResult> {
  const actor_id = await acting();
  const result = editDebrief(getDb(), {
    rfp_id,
    debrief_id: text(formData, "debrief_id"),
    what_worked: text(formData, "what_worked"),
    what_to_change: text(formData, "what_to_change"),
    awarded_to: text(formData, "awarded_to"),
    actor_id,
  });
  if (!result.ok) return { ok: false, message: result.error };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: "Debrief saved under your name. It keeps its original recorder." };
}

/** D-118. Reads a pasted award or regret notice, or the debrief notes, into the forms below. Records nothing else. */
export async function readNotesAction(rfp_id: string, formData: FormData): Promise<DebriefActionResult> {
  try {
    const actor_id = await acting();
    const r = await readOutcomeNotes(getDb(), gateway, { rfp_id, text: text(formData, "notes"), actor_id, correlation_id: `outcome-notes-${rfp_id}-${Date.now()}` });
    if (!r.ok) return { ok: false, message: r.error };
    revalidatePath(`/rfps/${rfp_id}/submission/debrief`);
    const p = r.proposal;
    const filled = [p.final_outcome && "the outcome", (p.what_worked || p.what_to_change) && "the debrief", p.marks.length && `${p.marks.length} ${p.marks.length === 1 ? "mark" : "marks"}`].filter(Boolean) as string[];
    return {
      ok: true,
      message: filled.length ? `Filled in ${filled.length > 1 ? `${filled.slice(0, -1).join(", ")} and ${filled.at(-1)}` : filled[0]}. Check them, then record.` : "Read it, but it doesn't say the outcome or give debrief points.",
    };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}
