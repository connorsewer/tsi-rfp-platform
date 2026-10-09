import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reversal, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { project_milestones, rfp_opportunities, tasks } from "@/lib/domain/schema";

/**
 * WO-ask step 2 (S2c). The reverse of each plan edit, for Undo this turn (`@/lib/actions/reverse`).
 * An edit that changed fields in place goes back by the same kind of event, before and after
 * swapped; a task added comes off as `task.removed`, and one removed goes back as `task.added`.
 */

type Task = typeof tasks.$inferSelect;
type Milestone = typeof project_milestones.$inferSelect;

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const titled = (e: WorkflowEventRow, row?: { title: string }) => `“${row?.title ?? (typeof meta(e).title === "string" ? meta(e).title : "That item")}”`;
const stays = (name: string): Reversal => ({ ok: false, why: `${name} has changed since, so it stays as it is now.` });
const gone = (name: string): Reversal => ({ ok: false, why: `${name} is no longer on the plan, so there is nothing to put back.` });
const unread = (name: string): Reversal => ({ ok: false, why: `The record doesn't say what ${name} was before, so it stays as it is now.` });

/**
 * One field the event changed: the row's column, the metadata key holding what the event left, and
 * the key holding what was there before. An `optional` field is one the event changes only sometimes
 * (a due date moves its start date only when the start would land after it): both keys are absent
 * when it didn't.
 */
type Field<R> = { column: keyof R & string; after: string; before: string; optional?: true };

interface FieldReverse<R> {
  load: (db: Db, id: string) => R | undefined;
  set: (db: Db, id: string, values: Partial<R>) => void;
  related: "task" | "milestone";
  fields: Field<R>[];
  /** Fields the reversing event carries beside the swapped ones, as the act's own event does. */
  keep?: (row: R) => Record<string, unknown>;
}

const taskRow = (db: Db, id: string) => db.select().from(tasks).where(eq(tasks.task_id, id)).get();
const milestoneRow = (db: Db, id: string) => db.select().from(project_milestones).where(eq(project_milestones.milestone_id, id)).get();
const setTask = (db: Db, id: string, values: Partial<Task>) => void db.update(tasks).set(values).where(eq(tasks.task_id, id)).run();
const setMilestone = (db: Db, id: string, values: Partial<Milestone>) => void db.update(project_milestones).set(values).where(eq(project_milestones.milestone_id, id)).run();

const onTask = (fields: Field<Task>[], keep?: FieldReverse<Task>["keep"]): FieldReverse<Task> => ({ load: taskRow, set: setTask, related: "task", fields, keep });
const onMilestone = (fields: Field<Milestone>[]): FieldReverse<Milestone> => ({ load: milestoneRow, set: setMilestone, related: "milestone", fields });

/**
 * An edit that changed fields in place goes back by the same kind of event, with before and after
 * swapped: only when every field it changed still holds what it left.
 */
function fieldReverse<R extends { title: string }>(spec: FieldReverse<R>): Reverser {
  return (db, e, by) => {
    const m = meta(e);
    const id = e.related_object_id ?? "";
    const row = spec.load(db, id);
    if (!row) return gone(titled(e));
    const changed = spec.fields.filter((f) => !f.optional || Object.hasOwn(m, f.after) || Object.hasOwn(m, f.before));
    if (changed.some((f) => !Object.hasOwn(m, f.before))) return unread(titled(e, row));
    if (changed.some((f) => canonical(row[f.column] ?? null) !== canonical(m[f.after] ?? null))) return stays(titled(e, row));
    const back = Object.fromEntries(changed.map((f) => [f.column, m[f.before] ?? null])) as Partial<R>;
    spec.set(db, id, back);
    const [first] = changed;
    const show = (v: unknown) => (v == null ? null : String(v));
    appendEvent(db, by.principal, {
      rfp_id: e.rfp_id,
      event_type: e.event_type,
      previous_state: show(row[first.column]),
      new_state: show(back[first.column]),
      reason: UNDID,
      related_object_type: spec.related,
      related_object_id: id,
      metadata: {
        title: row.title,
        ...spec.keep?.(row),
        ...Object.fromEntries(changed.flatMap((f) => [[f.before, row[f.column] ?? null], [f.after, back[f.column] ?? null]])),
        ...reverses(e, by),
      },
    });
    return { ok: true };
  };
}

/** A task Ask added comes off, while it is still exactly the row that went on. */
const reverseAdded: Reverser = (db, e, by) => {
  const id = e.related_object_id ?? "";
  const row = taskRow(db, id);
  if (!row) return gone(titled(e));
  const added = meta(e).row;
  if (!added) return unread(titled(e, row));
  if (canonical(row) !== canonical(added)) return stays(titled(e, row));
  db.delete(tasks).where(eq(tasks.task_id, id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "task.removed",
    previous_state: row.status,
    reason: UNDID,
    related_object_type: "task",
    related_object_id: id,
    metadata: { title: row.title, task_type: row.task_type, due_at: row.due_at, owner_id: row.owner_id, owner_role: row.owner_role, added_by_hand: !row.ai_run_id, ai_run_id: row.ai_run_id, row, ...reverses(e, by) },
  });
  return { ok: true };
};

/** A task Ask took off goes back as it was, id and all, while its RFP is still on file and nothing took its place. */
const reverseRemoved: Reverser = (db, e, by) => {
  const row = meta(e).row as Task | undefined;
  if (!row || row.task_id !== e.related_object_id) return unread(titled(e));
  if (taskRow(db, row.task_id)) return { ok: false, why: `${titled(e, row)} is back on the plan already.` };
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, row.rfp_id)).get()) return gone(titled(e, row));
  db.insert(tasks).values(row).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: "task.added",
    new_state: row.status,
    reason: UNDID,
    related_object_type: "task",
    related_object_id: row.task_id,
    metadata: { title: row.title, due_at: row.due_at, start_at: row.start_at, row, ...reverses(e, by) },
  });
  return { ok: true };
};

/** Each plan event Undo this turn can reverse, by type: what the seven plan acts Ask runs write. */
export const PLAN_REVERSERS = {
  "task.owner_assigned": fieldReverse(onTask([{ column: "owner_id", after: "owner_id", before: "previous_owner_id" }], (t) => ({ owner_role: t.owner_role }))),
  "task.status_changed": fieldReverse(
    onTask([
      { column: "status", after: "status", before: "previous_status" },
      { column: "completed_at", after: "completed_at", before: "previous_completed_at" },
    ]),
  ),
  "task.renamed": fieldReverse(onTask([{ column: "title", after: "title", before: "previous_title" }])),
  "task.due_changed": fieldReverse(
    onTask([
      { column: "due_at", after: "due_at", before: "previous_due_at" },
      { column: "start_at", after: "start_at", before: "previous_start_at", optional: true },
    ]),
  ),
  "task.added": reverseAdded,
  "task.removed": reverseRemoved,
  "milestone.renamed": fieldReverse(onMilestone([{ column: "title", after: "title", before: "previous_title" }])),
  "milestone.date_changed": fieldReverse(onMilestone([{ column: "planned_at", after: "planned_at", before: "previous_planned_at" }])),
  "milestone.status_changed": fieldReverse(
    onMilestone([
      { column: "status", after: "status", before: "previous_status" },
      { column: "actual_at", after: "actual_at", before: "previous_actual_at" },
    ]),
  ),
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
