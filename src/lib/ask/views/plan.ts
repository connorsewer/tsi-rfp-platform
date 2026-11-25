import { instantMs } from "@/lib/time/zone";
import { answeredCount } from "@/lib/decide/kickoff";
import { planPage } from "@/lib/decide/plan-page";
import { drafterReads, drafterReadsSentence } from "@/lib/draft/reads";
import type { FormLine } from "@/lib/extract/required-forms-view";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView, viewerOf } from "../view";

/** Plan & assign: the tier, who is on it, the milestones and tasks, the forms, the kick-off. */
export const planView = defineView({
  route: "/rfps/[rfp_id]/plan",
  title: "Plan & assign",
  read: ({ db, principal, params }) => {
    const p = planPage(db, params.rfp_id, viewerOf(db, principal));
    if (!p) return null;
    const { rfp } = p;
    const reads = drafterReads(db, params.rfp_id);
    const name = (id: string | null) => (id ? actorName(id, p.names) : null);
    // A form's name and condition are the buyer's words, read from the RFP's files.
    // D-210: with the repeats the sort folded into it, each one plan_unmerge_form separates.
    // D-419: an exhibit says how it goes to the buyer (exhibit_place_set changes it) and the file name it goes under, which carries the buyer's label.
    const form = (f: FormLine) => ({
      id: f.id,
      name: outside("buyer_file", f.name),
      provided: f.provided,
      only_if: outside("buyer_file", f.condition),
      ...(f.merged.length ? { merged: f.merged.map((m) => ({ id: m.id, name: outside("buyer_file", m.name) })) } : {}),
      ...(f.place ? { goes: f.place.value === "upload" ? "separate_file" : "inside_word_file", goes_set_by: f.place.from === "own" ? f.place.by : null, file: outside("buyer_file", f.file_name) } : {}),
    });
    return {
      rfp: {
        rfp_id: rfp.rfp_id,
        state: rfp.lifecycle_state,
        due: rfp.submission_deadline,
        submission_time_zone: rfp.submission_timezone,
        questions_due: rfp.questions_deadline ?? p.questionsFoundAt,
        // Found in the package and not yet confirmed on the RFP.
        questions_due_found: p.questionsFound ? outside("buyer_file", p.questionsFound) : null,
        submission_method: rfp.submission_method,
        submission_method_found: p.methodFound ? outside("buyer_file", p.methodFound) : null,
      },
      tier: { shown: p.shownTier, confirmed: p.tier, planned: p.planned, suggested: p.suggested, suggested_by_run: p.tierRec?.ai_run_id ?? null, settable_on_its_own: p.canSetTier },
      // D-220. An RFP past confirming with no tier on record (one the CRM brought in planning) waits on plan_set_tier.
      confirm: p.canSetTier && !p.tier ? "tier_missing" : !p.milestones.length ? null : p.canConfirm ? (p.planRunning ? "plan_being_redrawn" : "ready") : p.approved ? "confirmed" : "after_pursue",
      plan_running: p.planRunning,
      who: {
        deal_owner: name(rfp.opportunity_owner_id),
        lead: name(rfp.rfp_lead_id),
        writers: rfp.proposal_writer_ids.map(name),
        questions: p.load.questions,
        unowned: p.load.unowned.questions,
        unowned_done: p.load.unowned.done,
        people: p.load.people.map((l) => ({ name: name(l.person_id), writes: l.questions, done: l.done, expert_questions_open: l.asked, next_due: l.nextDue, instructions_to_confirm: l.confirms })),
        // Who a task can go to, with the id the owner picker sends, so an assignment names a real person.
        team: p.roster.map((r) => ({ id: r.id, name: r.name })),
      },
      milestones: p.milestones.map((m) => ({ id: m.milestone_id, title: m.title, planned: m.planned_at, status: m.status, owner: name(m.owner_id), late: p.deadlineMs !== null && instantMs(m.planned_at) > p.deadlineMs })),
      tasks: p.tasks.map((t) => ({ id: t.task_id, title: t.title, owner: name(t.owner_id), starts: t.start_at, due: t.due_at, status: t.status })),
      tasks_done: p.tasksDone,
      forms: {
        lists: p.forms.lists.map((l) => ({ title: l.title, groups: l.groups.map((g) => ({ title: g.title, forms: g.forms.map(form) })) })),
        not_sorted: p.forms.unsortedForms.map(form),
        read_as_requirements: p.forms.requirements.map(form),
      },
      kickoff: p.kickoff ? { answered: answeredCount(p.kickoff.answers), of: p.questions.length, recorded_by: name(p.kickoff.recorded_by), recorded_at: p.kickoff.recorded_at } : { waived: p.waived },
      // D-194 3d: the page's own sentence on what the next drafts will read about the bid.
      drafts_will_read: reads && drafterReadsSentence(reads),
    };
  },
});
