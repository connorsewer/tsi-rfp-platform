import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { gateway } from "@/lib/ai-gateway/index";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { startStep } from "@/lib/chain/steps";
import { EXHIBIT_PLACE, MILESTONE_STATUS, SUPPORT_TIER, TASK_STATUS } from "@/lib/domain/enums";
import { setExhibitPlace } from "@/lib/exhibits/exhibit-place";
import { firstDraftsLine, startFirstDrafts } from "@/lib/draft/autopilot";
import { latestDraftingJob } from "@/lib/draft/batch";
import { drafterLive } from "@/lib/extract/jobs";
import { editForm, FORM_CONDITION_MAX, FORM_NAME_MAX, unmergeForm } from "@/lib/extract/form-edit";
import { setFormKind, sortRequiredForms } from "@/lib/extract/required-forms";
import { label } from "@/lib/rfp/labels";
import { TIER_SUMMARY } from "./form-words";
import { assignTaskOwner, recordKickoffAnswers, setTaskStatus } from "./kickoff";
import { kickoffQuestions, setKickoffQuestions } from "./kickoff-questions";
import { confirmTierAndPlan, setTier } from "./plan";
import { tagConfirmJob, unconfirmTierAndPlan } from "./unconfirm";
import { addTask, editMilestone, editTask, removeTask, setMilestoneStatus } from "./plan-edits";
import * as P from "./plan-previews";

/**
 * Plan & assign, defined once (the tracer bullet). The page's buttons serve these
 * through `serverAction` in `app/rfps/[rfp_id]/plan/actions.ts`; Ask and outside agents will run the
 * same definitions. Each act that touches an RFP refuses a closed one before it runs.
 */
type Said = { ok: boolean; message: string };

// What each field is, and where its id is found: the words Ask's tools carry.
const rfp_id = z.string().min(1).describe("The RFP's id.");
const task_id = z.string().min(1).describe("The task's id, from the RFP's Plan & assign page.");
const milestone_id = z.string().min(1).describe("The milestone's id, from the RFP's Plan & assign page.");
const day = (what: string) => z.string().describe(`${what}, as YYYY-MM-DD.`);
const onRfp = (i: { rfp_id: string }) => i.rfp_id;

export const PLAN_ACTIONS = {
  /** D-067: the plan runs as a background job; the stage bar carries its progress. */
  plan_draw: defineAction({
    name: "plan_draw",
    title: "Draft the plan",
    describe: "Starts drafting the RFP's plan of tasks, milestones and owners as a background job.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.drawPreview(db, i),
    lasting: "Drafting runs a model, charged to you, and replaces the tasks and milestones already on the plan, with their owners and dates.",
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
    describe: "Sorts the RFP's required documents into Forms, the buyer's own documents, and Exhibits, what TSI provides.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.sortPreview(db, i),
    lasting: "Sorting runs a model, charged to you, and each document stays where it is sorted until someone moves it.",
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
    describe: "Moves one required document between Forms (kind form) and Exhibits (kind document).",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, required_artifact_id: z.string().min(1).describe("The required document's id, from Plan & assign."), kind: z.enum(["form", "document"]).describe("form for Forms, document for Exhibits.") }),
    preview: (i, { db }) => P.movePreview(db, i),
    lasting: "The document stays where it is moved: no later sort moves it back.",
    rfp: onRfp,
    run: (i, { db, principal }): Said => setFormKind(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-250, D-419: whether an exhibit goes to the buyer as a separate file or inside the Word file. */
  exhibit_place_set: defineAction({
    name: "exhibit_place_set",
    title: "Set where an exhibit goes out",
    describe: "Sets whether one exhibit goes in the Word response's appendices or is a file uploaded to the buyer separately.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      required_artifact_id: z.string().min(1).describe("The exhibit's id, from Plan & assign."),
      goes_in: z.enum(EXHIBIT_PLACE).nullable().describe("upload for a separate file, appendix for inside the Word file, or null for the suggested place (a separate file)."),
    }),
    preview: (i, { db }) => P.exhibitPlacePreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => setExhibitPlace(db, principal, i),
  }),

  /** D-210: a writer corrects a form's name, when it is due, or its case; no later sort changes it back. */
  plan_edit_form: defineAction({
    name: "plan_edit_form",
    title: "Correct a form",
    describe: "Corrects a required document's name, when it is due (with the bid, on award, or only if a case holds), or that case.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      required_artifact_id: z.string().min(1).describe("The required document's id, from Plan & assign."),
      name: z.string().max(FORM_NAME_MAX).nullish().describe("Its new name, or null to keep the name it has."),
      timing: z.enum(["with_bid", "on_award", "only_if"]).nullish().describe("with_bid, on_award or only_if, or null to keep when it is due."),
      condition: z.string().max(FORM_CONDITION_MAX).nullish().describe("For only_if, the case in plain words, like \"if bidding an alternate brand\", or null to keep the one it has."),
    }),
    preview: (i, { db }) => P.formEditPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => editForm(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-210: a row the sort folded into another as a repeat goes back on the list as its own row. */
  plan_unmerge_form: defineAction({
    name: "plan_unmerge_form",
    title: "Separate a form from a repeat",
    describe: "Puts a required document the sort folded into another as a repeat back on the list as its own row.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id: z.string().min(1).describe("The folded document's id, from its form's repeats on Plan & assign (merged[].id).") }),
    preview: (i, { db }) => P.formUnmergePreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => unmergeForm(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * "Confirm tier and plan", one act. The tier is recorded (an override with its
   * reason) and the plan approved together; a tier the plan wasn't drafted for is recorded and
   * the plan redrawn for it, to be confirmed when it's back. A tier override is on the always-human
   * list (AGENTS.md rule 12), so this is a confirm act: on Ask's card the tier and the reasons are the
   * person's, asked as the page's form asks them.
   */
  plan_confirm: defineAction({
    name: "plan_confirm",
    title: "Confirm tier and plan",
    describe: "Records the RFP's support tier and approves its plan, which moves the RFP to drafting.",
    class: "confirm",
    who: "writer",
    undo: "none",
    // D-558: Undo puts back the state, the next action and the tier; drafts stay.
    back: { act: "plan_unconfirm" },
    input: z.object({ rfp_id, tier: z.enum(SUPPORT_TIER, { error: "Choose a tier." }), override_reason: z.string(), kickoff_waiver_reason: z.string() }),
    person: [
      { name: "tier", label: "Support tier", kind: "choice", required: true, options: SUPPORT_TIER.map((t) => ({ value: t, label: label(t), hint: TIER_SUMMARY[t] })) },
      // A tier other than the suggestion is an override, recorded with its reason (rule 12).
      { name: "override_reason", label: "Why this differs from the suggestion", kind: "words", when: { field: "tier", differs: true } },
      { name: "kickoff_waiver_reason", label: "Why there was no kick-off", kind: "line" },
    ],
    preview: (i, { db }) => P.confirmPreview(db, i),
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
          if (redraw.ok) tagConfirmJob(db, redraw.job_id, result.confirmed_event_id);
          return { ok: true, message: `${recorded}. ${redraw.ok ? "The plan is being redrawn for it; confirm it here when it is back." : redraw.message}` };
        }
        // D-506: first drafts start now if they are not already going, each checked as it lands.
        const auto = await startFirstDrafts(db, gateway, i.rfp_id, "plan").catch(() => null);
        if (auto?.started) tagConfirmJob(db, auto.job_id, result.confirmed_event_id);
        const drafts = auto?.started ? ` ${firstDraftsLine(auto)}` : drafterLive(latestDraftingJob(db, i.rfp_id)) ? " Drafting is already underway." : "";
        const kickoff = result.plan.kickoff_waived ? " The missing kick-off is on the record." : "";
        return { ok: true, message: `${result.tier ? `${recorded} and the plan approved` : "Plan approved"}. The RFP moves to drafting.${kickoff}${drafts}` };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /**
   * D-558. Undo of Confirm tier and plan, the way back for plan_confirm (like Reopen for Close). It puts back the
   * state, the next action and the tier the confirm found; drafts, the kick-off record and plan edits stay.
   */
  plan_unconfirm: defineAction({
    name: "plan_unconfirm",
    title: "Undo Confirm tier and plan",
    describe: "Takes back the last Confirm tier and plan on an RFP, which goes back to Plan & assign with the tier it had, while drafts written since stay.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "Answers drafted since the confirm stay as they are, and the kick-off record stays.",
    back: { act: "plan_confirm" },
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.unconfirmPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      try {
        return unconfirmTierAndPlan(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id });
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /**
   * D-220. The tier on its own, once the plan is past confirming: it stays editable until the package goes out.
   * Picking a tier is the person's, and one other than the suggestion is an override (rule 12), so this is a confirm act.
   */
  plan_set_tier: defineAction({
    name: "plan_set_tier",
    title: "Set the support tier",
    describe: "Records or changes the RFP's support tier once its plan is approved, until the package goes out; one still planning moves to drafting.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, tier: z.enum(SUPPORT_TIER, { error: "Choose a tier." }), override_reason: z.string() }),
    person: [
      { name: "tier", label: "Support tier", kind: "choice", required: true, options: SUPPORT_TIER.map((t) => ({ value: t, label: label(t), hint: TIER_SUMMARY[t] })) },
      { name: "override_reason", label: "Why this differs from the suggestion", kind: "words", when: { field: "tier", differs: true } },
    ],
    preview: (i, { db }) => P.setTierPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      try {
        const r = setTier(db, { rfp_id: i.rfp_id, tier: i.tier, set_by: principal.actor_id, override_reason: i.override_reason, correlation_id: `decide-${i.rfp_id}-${Date.now()}` });
        const over = r.tier.override_flag ? ` over the suggested ${label(r.tier.assignment.recommended_tier).toLowerCase()}` : "";
        return { ok: true, message: `${label(i.tier)} tier recorded${over}.${r.to_drafting ? " The RFP moves to drafting, and the branded proposal is open." : ""}` };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /** Answers come by question id, with the questions the form showed (D-113). */
  plan_save_kickoff_answers: defineAction({
    name: "plan_save_kickoff_answers",
    title: "Save the kick-off answers",
    describe: "Saves the RFP's kick-off answers, each keyed by its question's id, with the questions as they were asked.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, answers: z.record(z.string(), z.string()).describe("Each answer, keyed by its kick-off question's id."), asked: z.array(z.object({ id: z.string(), text: z.string().max(300) })).describe("The kick-off questions as Plan & assign shows them.") }),
    preview: (i, { db }) => P.kickoffAnswersPreview(db, i),
    lasting: "The answers saved now are replaced for everyone planning this RFP; the record keeps the earlier ones.",
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = recordKickoffAnswers(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: `Kick-off answers saved: ${result.answered} of ${kickoffQuestions(db).length}.` };
    },
  }),

  /**
   * D-113. A super admin changes the kick-off questions every plan asks. Answers already
   * recorded keep their question (kickoff.ts), so nothing moves between questions.
   */
  plan_set_kickoff_questions: defineAction({
    name: "plan_set_kickoff_questions",
    title: "Change the kick-off questions",
    describe: "Replaces the kick-off questions every plan asks, keeping a question's id when it stays.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ questions: z.array(z.object({ id: z.string().nullable(), text: z.string() })) }),
    preview: (i, { db }) => P.kickoffQuestionsPreview(db, i),
    lasting: "Every plan asks the new questions from now on; answers already saved keep their own question's words.",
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
    describe: "Gives a plan task to a person, or back to its role when the owner is null.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, task_id, owner_id: z.string().nullable().describe("The person's id, from who.team on Plan & assign, or null to give the task back to its role.") }),
    preview: (i, { db, principal }) => P.assignPreview(db, i, principal),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = assignTaskOwner(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.owner_id ? "Task assigned." : "Task back to its role." };
    },
  }),

  plan_set_task_status: defineAction({
    name: "plan_set_task_status",
    title: "Set a task's status",
    describe: "Sets a plan task's status.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, task_id, status: z.string().describe(`One of ${TASK_STATUS.join(", ")}.`) }),
    preview: (i, { db }) => P.taskStatusPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = setTaskStatus(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.status === "complete" ? "Task done." : "Task status saved." };
    },
  }),

  /** A person adds a task the model didn't plan. */
  plan_add_task: defineAction({
    name: "plan_add_task",
    title: "Add a task",
    describe: "Adds a task to the RFP's plan, with a title and a due date.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, title: z.string(), due: day("When it is due") }),
    preview: (i, { db }) => P.addTaskPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = addTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: "Task added." };
    },
  }),

  /** A new name, a new due date, or both, saved in place on the row. */
  plan_edit_task: defineAction({
    name: "plan_edit_task",
    title: "Edit a task",
    describe: "Renames a plan task or changes its due date.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, task_id, title: z.string(), due: day("When it is due") }),
    preview: (i, { db }) => P.editTaskPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = editTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: result.changed ? "Task saved." : "Nothing changed." };
    },
  }),

  /** Only a task added by hand, or one nobody started, comes off the plan. */
  plan_remove_task: defineAction({
    name: "plan_remove_task",
    title: "Remove a task",
    describe: "Takes a task off the plan, which works only for one added by hand or one nobody has started.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, task_id }),
    preview: (i, { db }) => P.removeTaskPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = removeTask(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: "Task removed." };
    },
  }),

  /** A milestone renamed or re-dated in place on the timeline. */
  plan_edit_milestone: defineAction({
    name: "plan_edit_milestone",
    title: "Edit a milestone",
    describe: "Renames a plan milestone or changes its date.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, milestone_id, title: z.string(), date: day("The milestone's date") }),
    preview: (i, { db }) => P.editMilestonePreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = editMilestone(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: result.changed ? "Milestone saved." : "Nothing changed." };
    },
  }),

  plan_set_milestone_status: defineAction({
    name: "plan_set_milestone_status",
    title: "Set a milestone's status",
    describe: "Sets a plan milestone's status.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, milestone_id, status: z.string().describe(`One of ${MILESTONE_STATUS.join(", ")}.`) }),
    preview: (i, { db }) => P.milestoneStatusPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => {
      const result = setMilestoneStatus(db, { ...i, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      return { ok: true, message: i.status === "complete" ? "Milestone done." : "Milestone status saved." };
    },
  }),
};
