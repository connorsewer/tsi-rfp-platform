import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { gateway } from "@/lib/ai-gateway/index";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { continueChain, startStep } from "@/lib/chain/steps";
import { SUPPORT_TIER } from "@/lib/domain/enums";
import { startAutopilot } from "@/lib/draft/autopilot";
import { setFormKind, sortRequiredForms } from "@/lib/extract/required-forms";
import { label } from "@/lib/rfp/labels";
import { assignTaskOwner, recordKickoffAnswers, setTaskStatus } from "./kickoff";
import { kickoffQuestions, setKickoffQuestions } from "./kickoff-questions";
import { confirmTierAndPlan } from "./plan";
import { addTask, editMilestone, editTask, removeTask, setMilestoneStatus } from "./plan-edits";

/**
 * Plan & assign, defined once (WO-ask step 0a, the tracer bullet). The page's buttons serve these
 * through `serverAction` in `app/rfps/[rfp_id]/plan/actions.ts`; Ask and outside agents will run the
 * same definitions. Each act that touches an RFP refuses a closed one before it runs.
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1);
const onRfp = (i: { rfp_id: string }) => i.rfp_id;

export const PLAN_ACTIONS = {
  /** D-067: the plan runs as a background job; the stage bar carries its progress. */
  plan_draw: defineAction({
    name: "plan_draw",
    title: "Draft the plan",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const r = startStep(db, gateway, i.rfp_id, "plan", { actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /** D-150: "Sort these forms". One fast read while the person waits; a failure leaves them unsorted. */
  plan_sort_forms: defineAction({
    name: "plan_sort_forms",
    title: "Sort the forms",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    rfp: onRfp,
    run: async (i, { db, principal }): Promise<Said> => {
      const r = await sortRequiredForms(db, gateway, i.rfp_id, `forms-${i.rfp_id}-${Date.now()}`, { type: "user", id: principal.actor_id });
      return { ok: r.status !== "failed", message: r.message };
    },
  }),

  /** D-167: a writer moves one between Forms and Exhibits; no later read moves it back. */
  plan_move_form: defineAction({
    name: "plan_move_form",
    title: "Move a form",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, required_artifact_id: z.string().min(1), kind: z.enum(["form", "document"]) }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => setFormKind(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * AI plan 3.5: "Confirm tier and plan", one act. The tier is recorded (an override with its
   * reason) and the plan approved together; a tier the plan wasn't drafted for is recorded and
   * the plan redrawn for it, to be confirmed when it's back. A tier override is on the always-human
   * list (AGENTS.md rule 12), so this is a confirm act.
   */
  plan_confirm: defineAction({
    name: "plan_confirm",
    title: "Confirm tier and plan",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, tier: z.enum(SUPPORT_TIER, { error: "Choose a tier." }), override_reason: z.string(), kickoff_waiver_reason: z.string() }),
    rfp: onRfp,
    run: async (i, { db, principal }): Promise<Said> => {
      try {
        const result = confirmTierAndPlan(db, {
          rfp_id: i.rfp_id,
          tier: i.tier,
          confirmed_by: principal.actor_id,
          override_reason: i.override_reason,
          // D-066: the waiver reason is optional. With kick-off answers recorded there is no waiver.
          kickoff_waiver_reason: i.kickoff_waiver_reason.trim() || undefined,
          correlation_id: `decide-${i.rfp_id}-${Date.now()}`,
        });
        const over = result.tier?.override_flag ? ` over the suggested ${label(result.tier.assignment.recommended_tier).toLowerCase()}` : "";
        const recorded = `${label(i.tier)} tier recorded${over}`;
        if (result.status === "replan") {
          const redraw = startStep(db, gateway, i.rfp_id, "plan", { after: "tier_assigned", actor_id: principal.actor_id });
          return { ok: true, message: `${recorded}. ${redraw.ok ? "The plan is being redrawn for it; confirm it here when it's back." : redraw.message}` };
        }
        // The owner fill acts for the person who approved the plan (WO-ask step 0a).
        const next = continueChain(db, gateway, i.rfp_id, "plan_approved", { actor_id: principal.actor_id }) ? " Question owners are being filled from the expert map." : "";
        // AI plan phase 3: first drafts of what the library covers start now, checked as they land.
        const auto = await startAutopilot(db, gateway, i.rfp_id).catch(() => null);
        const drafts = auto?.started ? ` First drafts are underway for ${auto.plan.fits} ${auto.plan.fits === 1 ? "question" : "questions"} the library covers${auto.plan.gaps.length ? `; ${auto.plan.gaps.length} need an expert` : ""}.` : "";
        const kickoff = result.plan.kickoff_waived ? " The missing kick-off is on the record." : "";
        return { ok: true, message: `${result.tier ? `${recorded} and the plan approved` : "Plan approved"}. The RFP moves to drafting.${kickoff}${next}${drafts}` };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /** Answers come by question id, with the questions the form showed (D-113). */
  plan_save_kickoff_answers: defineAction({
    name: "plan_save_kickoff_answers",
    title: "Save the kick-off answers",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, answers: z.record(z.string(), z.string()), asked: z.array(z.object({ id: z.string(), text: z.string().max(300) })) }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = recordKickoffAnswers(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: `Kick-off answers saved: ${result.answered} of ${kickoffQuestions(db).length}.` };
    },
  }),

  /**
   * D-113 (AE-5). A super admin changes the kick-off questions every plan asks. Answers already
   * recorded keep their question (kickoff.ts), so nothing moves between questions.
   */
  plan_set_kickoff_questions: defineAction({
    name: "plan_set_kickoff_questions",
    title: "Change the kick-off questions",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({ questions: z.array(z.object({ id: z.string().nullable(), text: z.string() })) }),
    // Every RFP's plan asks these questions.
    refresh: () => ["/rfps"],
    run: (i, { db, principal }): Said => {
      const result = setKickoffQuestions(db, { questions: i.questions, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: result.changed ? `Saved the kick-off questions. ${result.summary}` : "The questions are as they were." };
    },
  }),

  plan_assign_task: defineAction({
    name: "plan_assign_task",
    title: "Assign a task",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, task_id: z.string().min(1), owner_id: z.string().nullable() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = assignTaskOwner(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.owner_id ? "Task assigned." : "Task back to its role." };
    },
  }),

  /** Audit M5: a person moves a plan task along. */
  plan_set_task_status: defineAction({
    name: "plan_set_task_status",
    title: "Set a task's status",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, task_id: z.string().min(1), status: z.string() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = setTaskStatus(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.status === "complete" ? "Task done." : "Task status saved." };
    },
  }),

  /** AE-2: a person adds a task the model didn't plan. */
  plan_add_task: defineAction({
    name: "plan_add_task",
    title: "Add a task",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, title: z.string(), due: z.string() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = addTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: "Task added." };
    },
  }),

  /** AE-2: a new name, a new due date, or both, saved in place on the row. */
  plan_edit_task: defineAction({
    name: "plan_edit_task",
    title: "Edit a task",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, task_id: z.string().min(1), title: z.string(), due: z.string() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = editTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: result.changed ? "Task saved." : "Nothing changed." };
    },
  }),

  /** AE-2: only a task added by hand, or one nobody started, comes off the plan. */
  plan_remove_task: defineAction({
    name: "plan_remove_task",
    title: "Remove a task",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, task_id: z.string().min(1) }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = removeTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: "Task removed." };
    },
  }),

  /** AE-2: a milestone renamed or re-dated in place on the timeline. */
  plan_edit_milestone: defineAction({
    name: "plan_edit_milestone",
    title: "Edit a milestone",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, milestone_id: z.string().min(1), title: z.string(), date: z.string() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = editMilestone(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: result.changed ? "Milestone saved." : "Nothing changed." };
    },
  }),

  /** AE-2: a person moves a milestone along. */
  plan_set_milestone_status: defineAction({
    name: "plan_set_milestone_status",
    title: "Set a milestone's status",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, milestone_id: z.string().min(1), status: z.string() }),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = setMilestoneStatus(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.status === "complete" ? "Milestone done." : "Milestone status saved." };
    },
  }),
};
