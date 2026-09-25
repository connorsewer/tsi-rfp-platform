"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { KICKOFF_QUESTIONS, approvePlan } from "@/lib/decide/plan";
import { continueChain, startStep } from "@/lib/chain/steps";
import { startAutopilot } from "@/lib/draft/autopilot";
import { assignTaskOwner, recordKickoffAnswers, setTaskStatus } from "@/lib/decide/kickoff";
import { addTask, editMilestone, editTask, removeTask, setMilestoneStatus } from "@/lib/decide/plan-edits";
import { acting } from "@/lib/shell/me";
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
      approved_by: await acting(),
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
  const result = recordKickoffAnswers(getDb(), { rfp_id, actor_id: (await acting()), answers });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: `Kick-off answers saved: ${result.answered} of ${KICKOFF_QUESTIONS.length}.` };
}

export async function submitTaskOwner(rfp_id: string, task_id: string, owner_id: string | null): Promise<DecideActionResult> {
  const result = assignTaskOwner(getDb(), { rfp_id, task_id, owner_id, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: owner_id ? "Task assigned." : "Task back to its role." };
}

/** Audit M5: a person moves a plan task along. */
export async function submitTaskStatus(rfp_id: string, task_id: string, status: string): Promise<DecideActionResult> {
  const result = setTaskStatus(getDb(), { rfp_id, task_id, status, actor_id: (await acting()) });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: status === "complete" ? "Task done." : "Task status saved." };
}

/** AE-2: a person adds a task the model didn't plan. */
export async function submitNewTask(rfp_id: string, title: string, due: string): Promise<DecideActionResult> {
  const result = addTask(getDb(), { rfp_id, title, due, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: "Task added." };
}

/** AE-2: a new name, a new due date, or both, saved in place on the row. */
export async function submitTaskEdit(rfp_id: string, task_id: string, title: string, due: string): Promise<DecideActionResult> {
  const result = editTask(getDb(), { rfp_id, task_id, title, due, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: result.changed ? "Task saved." : "Nothing changed." };
}

/** AE-2: only a task added by hand, or one nobody started, comes off the plan. */
export async function submitTaskRemoval(rfp_id: string, task_id: string): Promise<DecideActionResult> {
  const result = removeTask(getDb(), { rfp_id, task_id, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: "Task removed." };
}

/** AE-2: a milestone renamed or re-dated in place on the timeline. */
export async function submitMilestoneEdit(rfp_id: string, milestone_id: string, title: string, date: string): Promise<DecideActionResult> {
  const result = editMilestone(getDb(), { rfp_id, milestone_id, title, date, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: result.changed ? "Milestone saved." : "Nothing changed." };
}

/** AE-2: a person moves a milestone along. */
export async function submitMilestoneStatus(rfp_id: string, milestone_id: string, status: string): Promise<DecideActionResult> {
  const result = setMilestoneStatus(getDb(), { rfp_id, milestone_id, status, actor_id: await acting() });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: status === "complete" ? "Milestone done." : "Milestone status saved." };
}
