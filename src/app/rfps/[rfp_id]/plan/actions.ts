"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { KICKOFF_QUESTIONS, approvePlan } from "@/lib/decide/plan";
import { continueChain, startStep } from "@/lib/chain/steps";
import { startAutopilot } from "@/lib/draft/autopilot";
import { assignTaskOwner, recordKickoffAnswers, setTaskStatus } from "@/lib/decide/kickoff";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import type { DecideActionResult } from "../decision/actions";
import { plainError } from "@/lib/ai-gateway/plain-error";

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
}

/** D-067: the plan runs as a background job; the stage bar carries its progress. */
export async function runPlanGeneration(rfp_id: string): Promise<DecideActionResult> {
  const r = startStep(getDb(), gateway, rfp_id, "plan");
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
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
    const next = continueChain(getDb(), gateway, rfp_id, "plan_approved") ? " Question owners are being filled from the SME map." : "";
    // AI plan phase 3: first drafts of what the library covers start now, checked as they land.
    const auto = await startAutopilot(getDb(), gateway, rfp_id).catch(() => null);
    const drafts = auto?.started ? ` First drafts are underway for ${auto.plan.fits} ${auto.plan.fits === 1 ? "question" : "questions"} the library covers${auto.plan.gaps.length ? `; ${auto.plan.gaps.length} need an expert` : ""}.` : "";
    refresh(rfp_id);
    return { ok: true, message: (result.kickoff_waived ? "Plan approved. The RFP moves to drafting, and the missing kick-off is on the record." : "Plan approved. The RFP moves to drafting.") + next + drafts };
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

/** Audit M5: a person moves a plan task along. */
export async function submitTaskStatus(rfp_id: string, task_id: string, status: string): Promise<DecideActionResult> {
  const result = setTaskStatus(getDb(), { rfp_id, task_id, status, actor_id: DEMO_ACTOR_ID });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: status === "complete" ? "Task done." : "Task status saved." };
}
