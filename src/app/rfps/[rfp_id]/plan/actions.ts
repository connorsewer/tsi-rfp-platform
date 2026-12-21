"use server";

import { serverAction } from "@/lib/actions/server";
import type { KickoffQuestion } from "@/lib/decide/kickoff-questions";

/**
 * Plan & assign's buttons. Each act is defined once in `lib/decide/plan-actions.ts`;
 * these keep the arguments the page hands over and turn them into the definition's input.
 */

/** D-067: the plan runs as a background job; the stage bar carries its progress. */
export const runPlanGeneration = serverAction("plan_draw", (rfp_id: string) => ({ rfp_id }));

/** D-150: "Sort these forms". */
export const sortFormsAction = serverAction("plan_sort_forms", (rfp_id: string) => ({ rfp_id }));

/** D-167: a writer moves one between Forms and Exhibits. */
export const moveFormAction = serverAction("plan_move_form", (rfp_id: string, required_artifact_id: string, kind: string) => ({
  rfp_id,
  required_artifact_id,
  kind: kind === "form" ? "form" : "document",
}));

/** D-250, D-419: an exhibit goes as a separate file or inside the Word file; an empty value hands it back to the suggestion. */
export const exhibitPlaceAction = serverAction("exhibit_place_set", (rfp_id: string, required_artifact_id: string, goes_in: string) => ({
  rfp_id,
  required_artifact_id,
  goes_in: goes_in === "upload" || goes_in === "appendix" ? goes_in : null,
}));

/** D-419: "Choose its file": which of the RFP's exhibit files goes out for a buyer's exhibit. */
export const chooseFileAction = serverAction("artifact_choose_file", (rfp_id: string, required_artifact_id: string, exhibit_id: string) => ({ rfp_id, required_artifact_id, exhibit_id }));

/** D-210: a writer corrects a form's name, when it is due, or its case. */
export const editFormAction = serverAction("plan_edit_form", (rfp_id: string, required_artifact_id: string, formData: FormData) => {
  const timing = String(formData.get("timing") ?? "");
  return {
    rfp_id,
    required_artifact_id,
    name: String(formData.get("name") ?? ""),
    timing: timing === "with_bid" || timing === "on_award" || timing === "only_if" ? timing : null,
    condition: String(formData.get("condition") ?? ""),
  };
});

/** D-210: a repeat the sort folded in goes back on the list on its own. */
export const unmergeFormAction = serverAction("plan_unmerge_form", (rfp_id: string, required_artifact_id: string) => ({ rfp_id, required_artifact_id }));

export const submitTierAndPlan = serverAction("plan_confirm", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  tier: String(formData.get("tier") ?? ""),
  override_reason: String(formData.get("override_reason") ?? ""),
  kickoff_waiver_reason: String(formData.get("kickoff_waiver_reason") ?? ""),
}));

/** D-558. Undo of Confirm tier and plan, from its toast. */
export const undoTierAndPlan = serverAction("plan_unconfirm", (rfp_id: string) => ({ rfp_id }));

/** D-220. The tier on its own, after the plan is confirmed. */
export const submitTier = serverAction("plan_set_tier", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  tier: String(formData.get("tier") ?? ""),
  override_reason: String(formData.get("override_reason") ?? ""),
}));

/** Answers come by question id (`answer:<id>`), with the questions the form showed (D-113). */
export const submitKickoffAnswers = serverAction("plan_save_kickoff_answers", (rfp_id: string, formData: FormData) => {
  const answers: Record<string, string> = {};
  for (const [name, value] of formData) if (name.startsWith("answer:")) answers[name.slice(7)] = String(value);
  let asked: KickoffQuestion[] = [];
  try {
    const raw: unknown = JSON.parse(String(formData.get("asked") ?? "[]"));
    if (Array.isArray(raw)) asked = raw.filter((q): q is KickoffQuestion => typeof q?.id === "string" && typeof q?.text === "string").map((q) => ({ id: q.id, text: q.text.slice(0, 300) }));
  } catch {
    // An old form: answers alone.
  }
  return { rfp_id, answers, asked };
});

/** D-113. A super admin changes the kick-off questions every plan asks. */
export const submitKickoffQuestions = serverAction("plan_set_kickoff_questions", (_rfp_id: string, questions: { id: string | null; text: string }[]) => ({ questions }));

export const submitTaskOwner = serverAction("plan_assign_task", (rfp_id: string, task_id: string, owner_id: string | null) => ({ rfp_id, task_id, owner_id }));

export const submitTaskStatus = serverAction("plan_set_task_status", (rfp_id: string, task_id: string, status: string) => ({ rfp_id, task_id, status }));

/** A person adds a task the model didn't plan. */
export const submitNewTask = serverAction("plan_add_task", (rfp_id: string, title: string, due: string) => ({ rfp_id, title, due }));

/** A new name, a new due date, or both, saved in place on the row. */
export const submitTaskEdit = serverAction("plan_edit_task", (rfp_id: string, task_id: string, title: string, due: string) => ({ rfp_id, task_id, title, due }));

/** Only a task added by hand, or one nobody started, comes off the plan. */
export const submitTaskRemoval = serverAction("plan_remove_task", (rfp_id: string, task_id: string) => ({ rfp_id, task_id }));

/** A milestone renamed or re-dated in place on the timeline. */
export const submitMilestoneEdit = serverAction("plan_edit_milestone", (rfp_id: string, milestone_id: string, title: string, date: string) => ({ rfp_id, milestone_id, title, date }));

export const submitMilestoneStatus = serverAction("plan_set_milestone_status", (rfp_id: string, milestone_id: string, status: string) => ({ rfp_id, milestone_id, status }));
