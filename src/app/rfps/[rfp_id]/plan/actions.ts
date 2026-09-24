"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { KICKOFF_QUESTIONS, approvePlan, generatePlan } from "@/lib/decide/plan";
import { assignTaskOwner, recordKickoffAnswers } from "@/lib/decide/kickoff";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import type { DecideActionResult } from "../decision/actions";
import { plainError } from "@/lib/ai-gateway/plain-error";

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
}

export async function runPlanGeneration(rfp_id: string): Promise<DecideActionResult> {
  try {
    const result = await generatePlan(getDb(), gateway, rfp_id, correlation(rfp_id));
    refresh(rfp_id);
    if (result.status !== "ok") return { ok: false, message: result.reason ?? "no detail recorded" };
    const pulled = result.clamped > 0 ? ` ${result.clamped} date${result.clamped === 1 ? "" : "s"} past the deadline pulled back to it.` : "";
    const added = result.submission_milestone_added ? " A submission milestone was added at the deadline." : "";
    return { ok: true, message: `${result.milestones.length} milestones, ${result.tasks.length} tasks.${pulled}${added}` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

export async function submitPlanApproval(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  // D-066: the waiver reason is optional. With kick-off answers recorded there is no waiver.
  const reason = String(formData.get("kickoff_waiver_reason") ?? "").trim();
  try {
    const result = approvePlan(getDb(), {
      rfp_id,
      approved_by: String(formData.get("approved_by") ?? ""),
      kickoff_waiver_reason: reason || undefined,
      correlation_id: correlation(rfp_id),
    });
    refresh(rfp_id);
    return { ok: true, message: result.kickoff_waived ? "Plan approved. The RFP moves to drafting, and the missing kick-off is on the record." : "Plan approved. The RFP moves to drafting." };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

export async function submitKickoffAnswers(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const answers = KICKOFF_QUESTIONS.map((_, i) => String(formData.get(`answer_${i}`) ?? ""));
  const result = recordKickoffAnswers(getDb(), { rfp_id, actor_id: DEMO_ACTOR_ID, answers });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: `Kick-off answers saved: ${result.answered} of ${KICKOFF_QUESTIONS.length}.` };
}

export async function submitTaskOwner(rfp_id: string, task_id: string, owner_id: string | null): Promise<DecideActionResult> {
  const result = assignTaskOwner(getDb(), { rfp_id, task_id, owner_id, actor_id: DEMO_ACTOR_ID });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: owner_id ? "Task assigned." : "Task back to its role." };
}
