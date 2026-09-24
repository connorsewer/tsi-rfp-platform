"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { gateway } from "@/lib/ai-gateway/index";
import { readLossOnRecord } from "@/lib/outcomes/loss-judge";
import { markAnswer, recordDebrief } from "@/lib/outcomes/outcomes";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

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
    recorded_by: DEMO_ACTOR_ID,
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
    marked_by: DEMO_ACTOR_ID,
  });
  if (!result.ok) return { ok: false, message: result.error };
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  return { ok: true, message: mark === "reuse" ? "Marked to reuse. Its library sources rank a little higher." : "Marked to rework. Its library sources rank a little lower." };
}
