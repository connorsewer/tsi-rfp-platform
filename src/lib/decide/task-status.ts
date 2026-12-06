export const TASK_STATUS_CHOICES = ["not_started", "in_progress", "at_risk", "blocked", "complete", "cancelled"] as const;
export type TaskStatusChoice = (typeof TASK_STATUS_CHOICES)[number];

export const MILESTONE_STATUS_CHOICES = ["not_started", "in_progress", "at_risk", "complete", "missed", "waived", "cancelled"] as const;
export type MilestoneStatusChoice = (typeof MILESTONE_STATUS_CHOICES)[number];

export const PLAN_STATUS_WORDS: Record<TaskStatusChoice | MilestoneStatusChoice, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  at_risk: "At risk",
  blocked: "Blocked",
  complete: "Done",
  cancelled: "Dropped",
  missed: "Missed",
  waived: "Waived",
};

/** Started work stays on the record; drop it with the status instead. */
export const canRemoveTask = (task: { ai_run_id: string | null; status: string }): boolean => !task.ai_run_id || task.status === "not_started";
