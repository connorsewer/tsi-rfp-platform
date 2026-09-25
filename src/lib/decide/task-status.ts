/** The plan task states a person can pick, in the order the picker lists them (audit M5). */
export const TASK_STATUS_CHOICES = ["not_started", "in_progress", "at_risk", "blocked", "complete", "cancelled"] as const;
export type TaskStatusChoice = (typeof TASK_STATUS_CHOICES)[number];
