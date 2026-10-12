"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * The debrief's acts, defined once in `lib/outcomes/debrief-actions.ts` (WO-ask step 2, slice C).
 * They work on a closed RFP, and from Ask each goes on a card the person presses.
 */
export interface DebriefActionResult {
  ok: boolean;
  message: string;
}

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

/** Post-mortem notes on the latest outcome. */
export const submitDebrief = serverAction("debrief_record", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  what_worked: text(formData, "what_worked"),
  what_to_change: text(formData, "what_to_change"),
  awarded_to: text(formData, "awarded_to"),
}));

/** Reuse or rework, per approved answer. Library ranking reads it. */
export const submitAnswerMark = serverAction("debrief_mark_answer", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_id: text(formData, "requirement_id"),
  mark: text(formData, "mark"),
  note: text(formData, "note"),
}));

/** Audit AE-2: an earlier debrief's words corrected in place. Who recorded it stays on it. */
export const editDebriefAction = serverAction("debrief_edit", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  debrief_id: text(formData, "debrief_id"),
  what_worked: text(formData, "what_worked"),
  what_to_change: text(formData, "what_to_change"),
  awarded_to: text(formData, "awarded_to"),
}));

/** D-118. Reads a pasted award or regret notice, or the debrief notes, into the forms below. Records nothing else. */
export const readNotesAction = serverAction("debrief_read_notes", (rfp_id: string, formData: FormData) => ({ rfp_id, notes: text(formData, "notes") }));
