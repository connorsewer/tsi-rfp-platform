import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { project_milestones, rfp_opportunities, tasks, workflow_events } from "@/lib/domain/schema";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { PLAN_ACTIONS } from "./plan-actions";

// WO-ask step 0a, the tracer bullet: Plan & assign's acts are definitions, and each refuses a closed RFP (C3).

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.carter", role: "writer", via: "button", correlation_id: "c-1" };

function setup(lifecycle_state: "drafting" | "lost_closed") {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Plan actions", issuer_name: "Issuer", lifecycle_state, submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const task = db.insert(tasks).values({ rfp_id: rfp.rfp_id, task_type: "drafting", title: "Draft security answers", owner_role: "proposal_writer", start_at: "2026-11-05T00:00:00.000Z", due_at: "2026-11-10T00:00:00.000Z" }).returning().get();
  const milestone = db.insert(project_milestones).values({ rfp_id: rfp.rfp_id, milestone_type: "internal_review", title: "Internal review", planned_at: "2026-11-15T00:00:00.000Z" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, task_id: task.task_id, milestone_id: milestone.milestone_id };
}

/** One well-formed input per Plan act, so the closed check is what refuses it. */
function inputs(ids: { rfp_id: string; task_id: string; milestone_id: string }): Record<keyof typeof PLAN_ACTIONS, unknown> {
  const { rfp_id, task_id, milestone_id } = ids;
  return {
    plan_draw: { rfp_id },
    plan_sort_forms: { rfp_id },
    plan_move_form: { rfp_id, required_artifact_id: "ra-1", kind: "form" },
    plan_confirm: { rfp_id, tier: "standard", override_reason: "", kickoff_waiver_reason: "" },
    plan_save_kickoff_answers: { rfp_id, answers: {}, asked: [] },
    plan_set_kickoff_questions: { questions: [{ id: null, text: "Who is the buyer's decision maker?" }] },
    plan_assign_task: { rfp_id, task_id, owner_id: "p-neil" },
    plan_set_task_status: { rfp_id, task_id, status: "complete" },
    plan_add_task: { rfp_id, title: "Book the courier", due: "2026-11-18" },
    plan_edit_task: { rfp_id, task_id, title: "Draft the security answers", due: "2026-11-11" },
    plan_remove_task: { rfp_id, task_id },
    plan_edit_milestone: { rfp_id, milestone_id, title: "Red team", date: "2026-11-16" },
    plan_set_milestone_status: { rfp_id, milestone_id, status: "complete" },
  };
}

describe("Plan & assign definitions", () => {
  it("are registered under their own names", () => {
    for (const [key, def] of Object.entries(PLAN_ACTIONS)) expect(def.name).toBe(key);
  });

  it("each refuses a closed RFP and writes nothing (C3)", async () => {
    const ids = setup("lost_closed");
    const before = ids.db.select().from(workflow_events).all().length;
    const touching = (Object.values(PLAN_ACTIONS) as ActionDef[]).filter((d) => d.rfp);
    expect(touching.length).toBe(Object.keys(PLAN_ACTIONS).length - 1); // the kick-off questions belong to no one RFP
    for (const def of touching) {
      const r = await runAction(def, { ...NEIL, role: "super_admin" }, inputs(ids)[def.name as keyof typeof PLAN_ACTIONS], { db: ids.db });
      expect(r, def.name).toMatchObject({ ok: false, code: "rfp_closed" });
    }
    expect(ids.db.select().from(workflow_events).all().length).toBe(before);
  });

  it("runs on an open RFP as the principal", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_add_task, NEIL, inputs(ids).plan_add_task, { db: ids.db });
    expect(r).toEqual({ ok: true, message: "Task added." });
    const [ev] = ids.db.select().from(workflow_events).where(eq(workflow_events.event_type, "task.added")).all();
    expect(ev).toMatchObject({ actor_id: "neil.carter", actor_type: "user" });
  });

  it("keeps the button's words for a missing tier", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_confirm, NEIL, { rfp_id: ids.rfp_id, tier: "", override_reason: "", kickoff_waiver_reason: "" }, { db: ids.db });
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: "Choose a tier." });
  });

  it("leaves the kick-off questions to a super admin", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_set_kickoff_questions, NEIL, inputs(ids).plan_set_kickoff_questions, { db: ids.db });
    expect(r).toMatchObject({ ok: false, code: "not_allowed" });
  });
});
