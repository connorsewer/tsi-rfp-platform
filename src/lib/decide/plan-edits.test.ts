import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { project_milestones, rfp_opportunities, tasks, workflow_events } from "@/lib/domain/schema";
import { HAND_TASK_TYPE, addTask, editMilestone, editTask, planDay, removeTask, setMilestoneStatus } from "./plan-edits";
import { canRemoveTask } from "./task-status";

// 5 PM Eastern on Nov 20: the deadline day is Nov 20 on the RFP's clock.
const DEADLINE = "2026-11-20T22:00:00.000Z";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Transit 2026", issuer_name: "City of Springfield", lifecycle_state: "drafting", submission_deadline: DEADLINE, submission_timezone: "America/New_York" })
    .returning()
    .get();
  const rfp_id = rfp.rfp_id;
  const planned = db
    .insert(tasks)
    .values({ rfp_id, task_type: "drafting", title: "Draft security answers", owner_role: "proposal_writer", start_at: "2026-11-05T00:00:00.000Z", due_at: "2026-11-10T00:00:00.000Z", ai_run_id: "run-1" })
    .returning()
    .get();
  const review = db
    .insert(project_milestones)
    .values({ rfp_id, milestone_type: "internal_review", title: "Internal review", planned_at: "2026-11-15T00:00:00.000Z", ai_run_id: "run-1" })
    .returning()
    .get();
  const submission = db
    .insert(project_milestones)
    .values({ rfp_id, milestone_type: "submission", title: "Submit the response", planned_at: DEADLINE, source_deadline: true, ai_run_id: "run-1" })
    .returning()
    .get();
  return { db, rfp_id, planned, review, submission };
}

const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).orderBy(workflow_events.sequence).all();
const taskRow = (db: Db, task_id: string) => db.select().from(tasks).where(eq(tasks.task_id, task_id)).get();

describe("plan days (AE-2)", () => {
  it("stores a picked day the way the model's plan does, and refuses anything else", () => {
    expect(planDay("2026-11-10")).toBe("2026-11-10T00:00:00.000Z");
    expect(planDay(" 2026-11-10 ")).toBe("2026-11-10T00:00:00.000Z");
    expect(planDay("2026-02-30")).toBeNull();
    expect(planDay("Nov 10")).toBeNull();
    expect(planDay("")).toBeNull();
  });
});

describe("adding and removing plan tasks (AE-2)", () => {
  it("adds a hand task that starts today, due on the picked day, with one event", () => {
    const { db, rfp_id } = setup();
    const r = addTask(db, { rfp_id, title: "  Book the  courier ", due: "2026-11-18", actor_id: "nikki.parker", now: new Date("2026-11-02T15:00:00Z") });
    if (!r.ok) throw new Error(r.error);
    expect(r.task).toMatchObject({ title: "Book the courier", task_type: HAND_TASK_TYPE, due_at: "2026-11-18T00:00:00.000Z", start_at: "2026-11-02T00:00:00.000Z", ai_run_id: null, owner_id: null, status: "not_started" });
    const [ev] = eventsOf(db, "task.added");
    expect(ev).toMatchObject({ actor_id: "nikki.parker", actor_type: "user", related_object_type: "task", related_object_id: r.task.task_id });
    expect(ev.metadata).toMatchObject({ title: "Book the courier", due_at: "2026-11-18T00:00:00.000Z" });
  });

  it("starts a task on its due day when that is sooner than today", () => {
    const { db, rfp_id } = setup();
    const r = addTask(db, { rfp_id, title: "Catch up", due: "2026-11-01", actor_id: "nikki.parker", now: new Date("2026-11-03T15:00:00Z") });
    expect(r.ok && r.task.start_at).toBe("2026-11-01T00:00:00.000Z");
  });

  it("refuses an empty name, a missing date, a day past the deadline and a missing person", () => {
    const { db, rfp_id } = setup();
    expect(addTask(db, { rfp_id, title: " ", due: "2026-11-18", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "Give it a name." });
    expect(addTask(db, { rfp_id, title: "Courier", due: "", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "Pick a due date." });
    expect(addTask(db, { rfp_id, title: "Courier", due: "2026-11-21", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That's after the submission deadline, Nov 20. Pick a day on or before it." });
    expect(addTask(db, { rfp_id, title: "Courier", due: "2026-11-20", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(addTask(db, { rfp_id, title: "Courier", due: "2026-11-18", actor_id: "" }).ok).toBe(false);
    expect(eventsOf(db, "task.added")).toHaveLength(1);
  });

  it("removes a hand task or an unstarted one, and keeps started work on the plan", () => {
    const { db, rfp_id, planned } = setup();
    const hand = addTask(db, { rfp_id, title: "Courier", due: "2026-11-18", actor_id: "nikki.parker" });
    if (!hand.ok) throw new Error(hand.error);
    db.update(tasks).set({ status: "in_progress" }).where(eq(tasks.task_id, hand.task.task_id)).run();
    expect(canRemoveTask({ ai_run_id: null, status: "in_progress" })).toBe(true);
    expect(removeTask(db, { rfp_id, task_id: hand.task.task_id, actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    expect(taskRow(db, hand.task.task_id)).toBeUndefined();

    db.update(tasks).set({ status: "in_progress" }).where(eq(tasks.task_id, planned.task_id)).run();
    expect(removeTask(db, { rfp_id, task_id: planned.task_id, actor_id: "nikki.parker" })).toEqual({ ok: false, error: "This task has started, so it stays on the plan. Set its status to Dropped instead." });
    db.update(tasks).set({ status: "not_started" }).where(eq(tasks.task_id, planned.task_id)).run();
    expect(removeTask(db, { rfp_id, task_id: planned.task_id, actor_id: "nikki.parker" }).ok).toBe(true);

    const removed = eventsOf(db, "task.removed");
    expect(removed).toHaveLength(2);
    expect(removed[1].metadata).toMatchObject({ title: "Draft security answers", added_by_hand: false, ai_run_id: "run-1" });
  });

  it("won't touch a task on another RFP", () => {
    const { db, planned } = setup();
    const other = db.insert(rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other" }).returning().get();
    expect(removeTask(db, { rfp_id: other.rfp_id, task_id: planned.task_id, actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That task isn't on this plan." });
    expect(editTask(db, { rfp_id: other.rfp_id, task_id: planned.task_id, title: "x", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("editing plan tasks (AE-2)", () => {
  it("records a rename and a new due date as two events, and nothing for an unchanged save", () => {
    const { db, rfp_id, planned } = setup();
    expect(editTask(db, { rfp_id, task_id: planned.task_id, title: "Draft security answers", due: "2026-11-10", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: false });
    expect(editTask(db, { rfp_id, task_id: planned.task_id, title: "Draft InfoSec answers", due: "2026-11-12", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    expect(taskRow(db, planned.task_id)).toMatchObject({ title: "Draft InfoSec answers", due_at: "2026-11-12T00:00:00.000Z", start_at: "2026-11-05T00:00:00.000Z" });
    expect(eventsOf(db, "task.renamed")[0]).toMatchObject({ previous_state: "Draft security answers", new_state: "Draft InfoSec answers", actor_id: "nikki.parker" });
    expect(eventsOf(db, "task.due_changed")[0].metadata).toMatchObject({ previous_due_at: "2026-11-10T00:00:00.000Z", due_at: "2026-11-12T00:00:00.000Z" });
  });

  it("pulls the start back to a due date that moves before it", () => {
    const { db, rfp_id, planned } = setup();
    editTask(db, { rfp_id, task_id: planned.task_id, due: "2026-11-03", actor_id: "nikki.parker" });
    expect(taskRow(db, planned.task_id)).toMatchObject({ start_at: "2026-11-03T00:00:00.000Z", due_at: "2026-11-03T00:00:00.000Z" });
    expect(eventsOf(db, "task.due_changed")[0].metadata).toMatchObject({ previous_start_at: "2026-11-05T00:00:00.000Z" });
  });

  it("refuses a day past the deadline and leaves the row alone", () => {
    const { db, rfp_id, planned } = setup();
    expect(editTask(db, { rfp_id, task_id: planned.task_id, due: "2026-12-01", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(editTask(db, { rfp_id, task_id: planned.task_id, title: "", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "Give it a name." });
    expect(taskRow(db, planned.task_id)!.due_at).toBe("2026-11-10T00:00:00.000Z");
    expect(eventsOf(db, "task.due_changed")).toHaveLength(0);
  });
});

describe("editing milestones (AE-2)", () => {
  it("renames and re-dates a milestone with one event each", () => {
    const { db, rfp_id, review } = setup();
    expect(editMilestone(db, { rfp_id, milestone_id: review.milestone_id, title: "Pink team review", date: "2026-11-16", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    const row = db.select().from(project_milestones).where(eq(project_milestones.milestone_id, review.milestone_id)).get()!;
    expect(row).toMatchObject({ title: "Pink team review", planned_at: "2026-11-16T00:00:00.000Z" });
    expect(eventsOf(db, "milestone.renamed")[0]).toMatchObject({ related_object_type: "milestone", new_state: "Pink team review" });
    expect(eventsOf(db, "milestone.date_changed")[0].metadata).toMatchObject({ previous_planned_at: "2026-11-15T00:00:00.000Z", planned_at: "2026-11-16T00:00:00.000Z" });
  });

  it("keeps the deadline milestone on the deadline but lets a person rename it", () => {
    const { db, rfp_id, submission } = setup();
    expect(editMilestone(db, { rfp_id, milestone_id: submission.milestone_id, date: "2026-11-19", actor_id: "nikki.parker" })).toEqual({
      ok: false,
      error: "This milestone is the submission deadline. Change the deadline in the RFP details.",
    });
    // Saving the day it already sits on is not a move.
    expect(editMilestone(db, { rfp_id, milestone_id: submission.milestone_id, title: "Submit through Euna", date: "2026-11-20", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: true });
    const row = db.select().from(project_milestones).where(eq(project_milestones.milestone_id, submission.milestone_id)).get()!;
    expect(row).toMatchObject({ title: "Submit through Euna", planned_at: DEADLINE });
  });

  it("moves a milestone's status, stamping and clearing when it was done", () => {
    const { db, rfp_id, review } = setup();
    const at = new Date("2026-11-15T18:00:00Z");
    expect(setMilestoneStatus(db, { rfp_id, milestone_id: review.milestone_id, status: "complete", actor_id: "nikki.parker", now: at })).toEqual({ ok: true, changed: true });
    const read = () => db.select().from(project_milestones).where(eq(project_milestones.milestone_id, review.milestone_id)).get()!;
    expect(read()).toMatchObject({ status: "complete", actual_at: at.toISOString() });
    expect(setMilestoneStatus(db, { rfp_id, milestone_id: review.milestone_id, status: "complete", actor_id: "nikki.parker" })).toEqual({ ok: true, changed: false });
    setMilestoneStatus(db, { rfp_id, milestone_id: review.milestone_id, status: "at_risk", actor_id: "nikki.parker" });
    expect(read()).toMatchObject({ status: "at_risk", actual_at: null });
    expect(setMilestoneStatus(db, { rfp_id, milestone_id: review.milestone_id, status: "blocked", actor_id: "nikki.parker" })).toEqual({ ok: false, error: "That isn't a milestone status." });
    const evs = eventsOf(db, "milestone.status_changed");
    expect(evs.map((e) => [e.previous_state, e.new_state])).toEqual([
      ["not_started", "complete"],
      ["complete", "at_risk"],
    ]);
  });
});
