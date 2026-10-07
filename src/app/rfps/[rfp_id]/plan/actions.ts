"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/domain/db";
import { gateway } from "@/lib/ai-gateway/index";
import { confirmTierAndPlan } from "@/lib/decide/plan";
import { kickoffQuestions, setKickoffQuestions, type KickoffQuestion } from "@/lib/decide/kickoff-questions";
import type { SupportTier } from "@/lib/decide/tier";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import { label } from "@/components/rfp/labels";
import { continueChain, startStep } from "@/lib/chain/steps";
import { startAutopilot } from "@/lib/draft/autopilot";
import { assignTaskOwner, recordKickoffAnswers, setTaskStatus } from "@/lib/decide/kickoff";
import { addTask, editMilestone, editTask, removeTask, setMilestoneStatus } from "@/lib/decide/plan-edits";
import { acting, superAdmin, writer } from "@/lib/shell/me";
import type { DecideActionResult } from "../decision/actions";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { setFormKind, sortRequiredForms } from "@/lib/extract/required-forms";

const correlation = (rfp_id: string) => `decide-${rfp_id}-${Date.now()}`;

function refresh(rfp_id: string): void {
  revalidatePath(`/rfps/${rfp_id}`, "layout");
}

/** D-067: the plan runs as a background job; the stage bar carries its progress. */
export async function runPlanGeneration(rfp_id: string): Promise<DecideActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = startStep(getDb(), gateway, rfp_id, "plan");
  refresh(rfp_id);
  return { ok: r.ok, message: r.message };
}

/** D-150: "Sort these forms". One fast read while the person waits; a failure leaves them unsorted. */
export async function sortFormsAction(rfp_id: string): Promise<DecideActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = await sortRequiredForms(getDb(), gateway, rfp_id, `forms-${rfp_id}-${Date.now()}`, { type: "user", id: gate.me.actorId });
  refresh(rfp_id);
  return { ok: r.status !== "failed", message: r.message };
}

/** D-167: a writer moves one between Forms and Exhibits; no later read moves it back. */
export async function moveFormAction(rfp_id: string, required_artifact_id: string, kind: string): Promise<DecideActionResult> {
  const gate = await writer();
  if (!gate.ok) return gate;
  const r = setFormKind(getDb(), { rfp_id, required_artifact_id, kind: kind === "form" ? "form" : "document", actor_id: gate.me.actorId });
  if (r.ok) refresh(rfp_id);
  return r;
}

/**
 * AI plan 3.5: "Confirm tier and plan", one act. The tier is recorded (an override with its
 * reason) and the plan approved together; a tier the plan wasn't drafted for is recorded and
 * the plan redrawn for it, to be confirmed when it's back.
 */
export async function submitTierAndPlan(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const tier = String(formData.get("tier") ?? "") as SupportTier;
  if (!SUPPORT_TIER.includes(tier)) return { ok: false, message: "Choose a tier." };
  // D-066: the waiver reason is optional. With kick-off answers recorded there is no waiver.
  const waiver = String(formData.get("kickoff_waiver_reason") ?? "").trim();
  try {
    const db = getDb();
    const result = confirmTierAndPlan(db, {
      rfp_id,
      tier,
      confirmed_by: await acting(),
      override_reason: String(formData.get("override_reason") ?? ""),
      kickoff_waiver_reason: waiver || undefined,
      correlation_id: correlation(rfp_id),
    });
    const over = result.tier?.override_flag ? ` over the suggested ${label(result.tier.assignment.recommended_tier).toLowerCase()}` : "";
    const recorded = `${label(tier)} tier recorded${over}`;
    if (result.status === "replan") {
      const redraw = startStep(db, gateway, rfp_id, "plan", { after: "tier_assigned" });
      refresh(rfp_id);
      return { ok: true, message: `${recorded}. ${redraw.ok ? "The plan is being redrawn for it; confirm it here when it's back." : redraw.message}` };
    }
    const next = continueChain(db, gateway, rfp_id, "plan_approved") ? " Question owners are being filled from the expert map." : "";
    // AI plan phase 3: first drafts of what the library covers start now, checked as they land.
    const auto = await startAutopilot(db, gateway, rfp_id).catch(() => null);
    const drafts = auto?.started ? ` First drafts are underway for ${auto.plan.fits} ${auto.plan.fits === 1 ? "question" : "questions"} the library covers${auto.plan.gaps.length ? `; ${auto.plan.gaps.length} need an expert` : ""}.` : "";
    const kickoff = result.plan.kickoff_waived ? " The missing kick-off is on the record." : "";
    refresh(rfp_id);
    return { ok: true, message: `${result.tier ? `${recorded} and the plan approved` : "Plan approved"}. The RFP moves to drafting.${kickoff}${next}${drafts}` };
  } catch (err) {
    return { ok: false, message: plainError(err) };
  }
}

/** Answers come by question id (`answer:<id>`), with the questions the form showed (D-113). */
export async function submitKickoffAnswers(rfp_id: string, formData: FormData): Promise<DecideActionResult> {
  const answers: Record<string, string> = {};
  for (const [name, value] of formData) if (name.startsWith("answer:")) answers[name.slice(7)] = String(value);
  let asked: KickoffQuestion[] = [];
  try {
    const raw: unknown = JSON.parse(String(formData.get("asked") ?? "[]"));
    if (Array.isArray(raw)) asked = raw.filter((q): q is KickoffQuestion => typeof q?.id === "string" && typeof q?.text === "string").map((q) => ({ id: q.id, text: q.text.slice(0, 300) }));
  } catch {
    // An old form: answers alone.
  }
  const result = recordKickoffAnswers(getDb(), { rfp_id, actor_id: await acting(), answers, asked });
  if (!result.ok) return { ok: false, message: result.error };
  refresh(rfp_id);
  return { ok: true, message: `Kick-off answers saved: ${result.answered} of ${kickoffQuestions(getDb()).length}.` };
}

/**
 * D-113 (AE-5). A super admin changes the kick-off questions every plan asks. Answers already
 * recorded keep their question (kickoff.ts), so nothing moves between questions.
 */
export async function submitKickoffQuestions(rfp_id: string, questions: { id: string | null; text: string }[]): Promise<{ ok: boolean; message: string; admin?: true }> {
  const gate = await superAdmin();
  if (!gate.ok) return gate;
  const result = setKickoffQuestions(getDb(), { questions, actor_id: gate.me.actorId });
  if (!result.ok) return { ok: false, message: result.error };
  // Every RFP's plan asks these questions.
  revalidatePath("/rfps", "layout");
  refresh(rfp_id);
  return { ok: true, message: result.changed ? `Saved the kick-off questions. ${result.summary}` : "The questions are as they were." };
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
