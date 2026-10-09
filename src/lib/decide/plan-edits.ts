import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { project_milestones, rfp_opportunities, tasks } from "@/lib/domain/schema";
import { plannedDate as dayOf, plannedDay } from "@/lib/format/date";
import { teamZone, dayInZone, readInstant, zoneOr } from "@/lib/time/zone";
import { emit } from "./context";
import type { MilestoneRow, TaskRow } from "./plan";
import { MILESTONE_STATUS_CHOICES, canRemoveTask, type MilestoneStatusChoice } from "./task-status";

/**
 * AE-2 (admin-editing gaps 4 and 9). A person keeps the plan true after the model writes it:
 * add a task, rename or re-date a task or milestone, move a milestone along, and take off a
 * task that was added by hand or never started. Each change is one workflow event, so the
 * Activity log reads the plan's history the way it reads the model's first pass.
 *
 * Dates are days, not moments. A picked day is stored the way the model's plan stores one
 * (midnight UTC), so `plannedDay` prints it as that day and the table keeps sorting by string.
 * No day may sit past the submission deadline, read on the RFP's own clock; that is the plan's
 * invariant whoever writes the date (plan.ts clamps the model to it).
 */

/** The task type a hand-added task carries. The Type column reads it as "Added by hand". */
export const HAND_TASK_TYPE = "added_by_hand";

const TITLE_MAX = 200;

export type PlanEditResult = { ok: true; changed: boolean } | { ok: false; error: string };

/** A picked day ("2026-11-10") as the plan stores one, or null when it isn't a real day. */
export function planDay(day: string): string | null {
  const text = day.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const real = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (real.getUTCMonth() !== +m[2] - 1 || real.getUTCDate() !== +m[3]) return null;
  return `${text}T00:00:00.000Z`;
}

/** Why a day can't go on this RFP's plan, or null when it can. */
export function pastDeadline(db: Db, rfp_id: string, day: string): string | null {
  const rfp = db.select({ deadline: rfp_opportunities.submission_deadline, zone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const at = readInstant(rfp?.deadline, rfp?.zone);
  if (!at) return null;
  const last = dayInZone(at, zoneOr(rfp?.zone));
  return day.slice(0, 10) > last ? `That's after the submission deadline, ${plannedDay(last)}. Pick a day on or before it.` : null;
}

export function cleanTitle(title: string): string | { error: string } {
  const text = title.replace(/\s+/g, " ").trim();
  if (!text) return { error: "Give it a name." };
  if (text.length > TITLE_MAX) return { error: `Keep the name under ${TITLE_MAX} characters.` };
  return text;
}

function needActor(actor_id: string): string | null {
  return actor_id.trim() || null;
}

const correlation = (kind: string, id: string) => `${kind}-${id}-${Date.now()}`;

/**
 * A person adds a task the model didn't plan. It starts today (or on its due day, when that is
 * sooner), goes to nobody until someone is named, and carries no model run, which is what lets
 * it come off again. One `task.added` event.
 */
export function addTask(
  db: Db,
  input: { rfp_id: string; title: string; due: string; actor_id: string; now?: Date },
): { ok: true; task: TaskRow } | { ok: false; error: string } {
  const actor_id = needActor(input.actor_id);
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()) {
    return { ok: false, error: "That RFP isn't on file." };
  }
  const title = cleanTitle(input.title);
  if (typeof title !== "string") return { ok: false, error: title.error };
  const due_at = planDay(input.due);
  if (!due_at) return { ok: false, error: "Pick a due date." };
  const late = pastDeadline(db, input.rfp_id, due_at);
  if (late) return { ok: false, error: late };
  const today = planDay(dayInZone(input.now ?? new Date(), teamZone()))!;
  const task = db
    .insert(tasks)
    .values({ rfp_id: input.rfp_id, task_type: HAND_TASK_TYPE, title, start_at: today < due_at ? today : due_at, due_at })
    .returning()
    .get();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: correlation("task-add", task.task_id),
    event_type: "task.added",
    actor_type: "user",
    actor_id,
    new_state: task.status,
    related_object_type: "task",
    related_object_id: task.task_id,
    // The whole row as it went on, so Undo this turn takes it off only while it is still just that (WO-ask step 2).
    metadata: { title, due_at, start_at: task.start_at, row: task },
  });
  return { ok: true, task };
}

/**
 * A person renames a task, moves its due date, or both. Each field that changed is its own event
 * (`task.renamed`, `task.due_changed`); a save that changes nothing records nothing. A start date
 * that would land after the new due date comes back to it, as the model's plan does.
 */
export function editTask(db: Db, input: { rfp_id: string; task_id: string; title?: string; due?: string; actor_id: string }): PlanEditResult {
  const actor_id = needActor(input.actor_id);
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const task = db.select().from(tasks).where(and(eq(tasks.task_id, input.task_id), eq(tasks.rfp_id, input.rfp_id))).get();
  if (!task) return { ok: false, error: "That task isn't on this plan." };

  let title = task.title;
  if (input.title !== undefined) {
    const clean = cleanTitle(input.title);
    if (typeof clean !== "string") return { ok: false, error: clean.error };
    title = clean;
  }
  let due_at = task.due_at;
  if (input.due !== undefined) {
    const day = planDay(input.due);
    if (!day) return { ok: false, error: "Pick a due date." };
    // Only a moved day is checked: a date the model already wrote stays as it was.
    if (day.slice(0, 10) !== dayOf(task.due_at)) {
      const late = pastDeadline(db, input.rfp_id, day);
      if (late) return { ok: false, error: late };
      due_at = day;
    }
  }
  const renamed = title !== task.title;
  const moved = due_at !== task.due_at;
  if (!renamed && !moved) return { ok: true, changed: false };

  const start_at = moved && Date.parse(task.start_at) > Date.parse(due_at) ? due_at : task.start_at;
  db.update(tasks).set({ title, due_at, start_at }).where(eq(tasks.task_id, task.task_id)).run();
  const base = { rfp_id: input.rfp_id, correlation_id: correlation("task-edit", task.task_id), actor_type: "user" as const, actor_id, related_object_type: "task", related_object_id: task.task_id };
  if (renamed) emit(db, { ...base, event_type: "task.renamed", previous_state: task.title, new_state: title, metadata: { previous_title: task.title, title } });
  if (moved) {
    emit(db, {
      ...base,
      event_type: "task.due_changed",
      previous_state: task.due_at,
      new_state: due_at,
      metadata: { previous_due_at: task.due_at, due_at, title, ...(start_at !== task.start_at ? { previous_start_at: task.start_at, start_at } : {}) },
    });
  }
  return { ok: true, changed: true };
}

/**
 * A person takes a task off the plan. Only one added by hand, or one nobody has started: work
 * under way is dropped with its status, so the record keeps it. The row goes; the `task.removed`
 * event keeps what it was.
 */
export function removeTask(db: Db, input: { rfp_id: string; task_id: string; actor_id: string }): PlanEditResult {
  const actor_id = needActor(input.actor_id);
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const task = db.select().from(tasks).where(and(eq(tasks.task_id, input.task_id), eq(tasks.rfp_id, input.rfp_id))).get();
  if (!task) return { ok: false, error: "That task isn't on this plan." };
  if (!canRemoveTask(task)) return { ok: false, error: "This task has started, so it stays on the plan. Set its status to Dropped instead." };
  db.delete(tasks).where(eq(tasks.task_id, task.task_id)).run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: correlation("task-remove", task.task_id),
    event_type: "task.removed",
    actor_type: "user",
    actor_id,
    previous_state: task.status,
    related_object_type: "task",
    related_object_id: task.task_id,
    metadata: {
      title: task.title,
      task_type: task.task_type,
      due_at: task.due_at,
      owner_id: task.owner_id,
      owner_role: task.owner_role,
      added_by_hand: !task.ai_run_id,
      ai_run_id: task.ai_run_id,
      // The whole row, so Undo this turn can put it back exactly (WO-ask step 2).
      row: task,
    },
  });
  return { ok: true, changed: true };
}

/**
 * A person renames a milestone or moves its date. The deadline milestone is the RFP's own
 * deadline, so it keeps its date here: that moves with the deadline in the RFP details.
 */
export function editMilestone(db: Db, input: { rfp_id: string; milestone_id: string; title?: string; date?: string; actor_id: string }): PlanEditResult {
  const actor_id = needActor(input.actor_id);
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  const milestone = loadMilestone(db, input.rfp_id, input.milestone_id);
  if (!milestone) return { ok: false, error: "That milestone isn't on this plan." };

  let title = milestone.title;
  if (input.title !== undefined) {
    const clean = cleanTitle(input.title);
    if (typeof clean !== "string") return { ok: false, error: clean.error };
    title = clean;
  }
  let planned_at = milestone.planned_at;
  if (input.date !== undefined) {
    const day = planDay(input.date);
    if (!day) return { ok: false, error: "Pick a date." };
    if (day.slice(0, 10) !== dayOf(milestone.planned_at)) {
      if (milestone.source_deadline) return { ok: false, error: "This milestone is the submission deadline. Change the deadline in the RFP details." };
      const late = pastDeadline(db, input.rfp_id, day);
      if (late) return { ok: false, error: late };
      planned_at = day;
    }
  }
  const renamed = title !== milestone.title;
  const moved = planned_at !== milestone.planned_at;
  if (!renamed && !moved) return { ok: true, changed: false };

  db.update(project_milestones).set({ title, planned_at }).where(eq(project_milestones.milestone_id, milestone.milestone_id)).run();
  const base = {
    rfp_id: input.rfp_id,
    correlation_id: correlation("milestone-edit", milestone.milestone_id),
    actor_type: "user" as const,
    actor_id,
    related_object_type: "milestone",
    related_object_id: milestone.milestone_id,
  };
  if (renamed) emit(db, { ...base, event_type: "milestone.renamed", previous_state: milestone.title, new_state: title, metadata: { previous_title: milestone.title, title } });
  if (moved) {
    emit(db, { ...base, event_type: "milestone.date_changed", previous_state: milestone.planned_at, new_state: planned_at, metadata: { previous_planned_at: milestone.planned_at, planned_at, title } });
  }
  return { ok: true, changed: true };
}

/** A person moves a milestone along. Done stamps `actual_at`; moving it back clears it. One `milestone.status_changed` event. */
export function setMilestoneStatus(db: Db, input: { rfp_id: string; milestone_id: string; status: string; actor_id: string; now?: Date }): PlanEditResult {
  const actor_id = needActor(input.actor_id);
  if (!actor_id) return { ok: false, error: "A person has to make this change." };
  if (!(MILESTONE_STATUS_CHOICES as readonly string[]).includes(input.status)) return { ok: false, error: "That isn't a milestone status." };
  const status = input.status as MilestoneStatusChoice;
  const milestone = loadMilestone(db, input.rfp_id, input.milestone_id);
  if (!milestone) return { ok: false, error: "That milestone isn't on this plan." };
  if (milestone.status === status) return { ok: true, changed: false };
  const actual_at = status === "complete" ? (input.now ?? new Date()).toISOString() : null;
  db.update(project_milestones).set({ status, actual_at }).where(eq(project_milestones.milestone_id, milestone.milestone_id)).run();
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: correlation("milestone-status", milestone.milestone_id),
    event_type: "milestone.status_changed",
    actor_type: "user",
    actor_id,
    previous_state: milestone.status,
    new_state: status,
    related_object_type: "milestone",
    related_object_id: milestone.milestone_id,
    metadata: { previous_status: milestone.status, status, previous_actual_at: milestone.actual_at, actual_at, title: milestone.title },
  });
  return { ok: true, changed: true };
}

function loadMilestone(db: Db, rfp_id: string, milestone_id: string): MilestoneRow | undefined {
  return db.select().from(project_milestones).where(and(eq(project_milestones.milestone_id, milestone_id), eq(project_milestones.rfp_id, rfp_id))).get();
}
