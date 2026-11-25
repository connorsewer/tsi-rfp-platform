import { and, eq } from "drizzle-orm";
import type { ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { latestStepJob } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import { people, project_milestones, required_artifacts, rfp_opportunities, tasks } from "@/lib/domain/schema";
import { isJobLive } from "@/lib/extract/jobs";
import { formEditOf, unmergeOf, type FormEdit } from "@/lib/extract/form-edit";
import { staleForms, unsortedForms } from "@/lib/extract/required-forms";
import { plannedDate, plannedDay } from "@/lib/format/date";
import { label } from "@/lib/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { kickoffAnswers } from "./kickoff";
import { kickoffQuestions, planQuestions } from "./kickoff-questions";
import { PLANNABLE_STATES, TIER_CHANGE_STATES } from "./plan";
import { cleanTitle, pastDeadline, planDay } from "./plan-edits";
import { tierAndPlan } from "./plan-page";
import { lastConfirm, unconfirmRefusal } from "./unconfirm";
import { roleLabel } from "./roles";
import { MILESTONE_STATUS_CHOICES, PLAN_STATUS_WORDS, TASK_STATUS_CHOICES, canRemoveTask } from "./task-status";

/**
 * What each Plan & assign act's card says before anyone presses it, and what it
 * read to say it. Ask puts these acts on cards (none has a reverse yet), so each preview names the
 * record in the plan's own words and refuses, in the one shape, when there is nothing to show: the
 * task is gone, or the act would change nothing. The checks the act itself makes stay in the act;
 * a preview repeats only those a card shouldn't be made without. The tasks and milestones tables
 * keep no version, so a preview's version is a digest of the fields it read (`digest`).
 */

type Preview = ActionPreview | ActionRefusal;

const nope = (message: string) => refuse("invalid_input", message);

const rfpRow = (db: Db, rfp_id: string) =>
  db
    .select({ name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state, deadline: rfp_opportunities.submission_deadline, zone: rfp_opportunities.submission_timezone })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfp_id))
    .get();

const taskOf = (db: Db, rfp_id: string, task_id: string) => db.select().from(tasks).where(and(eq(tasks.task_id, task_id), eq(tasks.rfp_id, rfp_id))).get();
const milestoneOf = (db: Db, rfp_id: string, milestone_id: string) =>
  db.select().from(project_milestones).where(and(eq(project_milestones.milestone_id, milestone_id), eq(project_milestones.rfp_id, rfp_id))).get();

const NO_TASK = "That task is not on this RFP's plan. Read the plan again for its id.";
const NO_MILESTONE = "That milestone is not on this RFP's plan. Read the plan again for its id.";

/** The deadline a moved date is checked against, as a version: a card that re-dates something moves on when the deadline does. */
const deadlineVersion = (db: Db, rfp_id: string) => {
  const r = rfpRow(db, rfp_id);
  return { [`rfp_opportunities:${rfp_id}`]: digest(r?.deadline ?? null, r?.zone ?? null) };
};

const statusWords = (status: string) => PLAN_STATUS_WORDS[status as keyof typeof PLAN_STATUS_WORDS] ?? label(status);

/** Who holds a task or milestone now: its person, or its role. */
function holder(db: Db, row: { owner_id: string | null; owner_role: string | null }): string {
  if (!row.owner_id) return roleLabel(row.owner_role);
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, row.owner_id)).get()?.name;
  return name ?? actorName(row.owner_id);
}

export function drawPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return nope("That RFP cannot be found.");
  if (!(PLANNABLE_STATES as readonly string[]).includes(rfp.state)) return nope(`Only an RFP being pursued gets a plan. This one is at ${quoted(label(rfp.state))}.`);
  const job = latestStepJob(db, i.rfp_id, "plan");
  if (isJobLive(job)) return nope("The plan is already being drafted. It shows on Plan & assign when it is back.");
  const taskIds = db.select({ id: tasks.task_id }).from(tasks).where(eq(tasks.rfp_id, i.rfp_id)).all().map((t) => t.id).sort();
  const milestoneIds = db.select({ id: project_milestones.milestone_id }).from(project_milestones).where(eq(project_milestones.rfp_id, i.rfp_id)).all().map((m) => m.id).sort();
  const has = taskIds.length + milestoneIds.length > 0;
  const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
  return {
    says: has ? `Draw the plan for ${rfp.name} again, replacing its ${count(taskIds.length, "task")} and ${count(milestoneIds.length, "milestone")}` : `Draft the plan for ${rfp.name}`,
    shows: { rfp: rfp.name, tasks: taskIds.length, milestones: milestoneIds.length },
    versions: { [`plan:${i.rfp_id}`]: digest(taskIds, milestoneIds, rfp.state, job?.job_id ?? null) },
  };
}

export function sortPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return nope("That RFP cannot be found.");
  const unsorted = unsortedForms(db, i.rfp_id).map((a) => a.required_artifact_id);
  const stale = staleForms(db, i.rfp_id).map((a) => a.required_artifact_id);
  const n = new Set([...unsorted, ...stale]).size;
  if (!n) return nope("Every required document on this RFP is sorted already.");
  return {
    says: `Sort ${n} required ${n === 1 ? "document" : "documents"} on ${rfp.name} into Forms and Exhibits`,
    shows: { rfp: rfp.name, documents: n },
    versions: { [`required_artifacts:${i.rfp_id}`]: digest(unsorted.sort(), stale.sort()) },
  };
}

export function movePreview(db: Db, i: { rfp_id: string; required_artifact_id: string; kind: "form" | "document" }): Preview {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, i.required_artifact_id)).get();
  if (!a || a.rfp_id !== i.rfp_id || a.merged_into) return nope("That document is not on this RFP's list. Read Plan & assign again for its id.");
  const where = i.kind === "form" ? "Forms" : "Exhibits";
  if (a.kind === i.kind) return nope(`${quoted(a.name)} is already under ${where}.`);
  return {
    says: `Move ${quoted(a.name)} to ${where}`,
    shows: { document: a.name, before: a.kind === "form" ? "Forms" : a.kind === "document" ? "Exhibits" : "Not sorted", after: where },
    versions: { [`required_artifacts:${a.required_artifact_id}`]: digest(a.name, a.kind, a.timing) },
    from: "buyer_file",
  };
}

/** D-250, D-419: where an exhibit goes out, a separate file or inside the Word file; null hands it back to the suggestion. */
export function exhibitPlacePreview(db: Db, i: { rfp_id: string; required_artifact_id: string; goes_in: string | null }): Preview {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, i.required_artifact_id)).get();
  if (!a || a.rfp_id !== i.rfp_id || a.merged_into) return nope("That document is not on this RFP's list. Read Plan & assign again for its id.");
  if (a.kind !== "document") return nope(`${quoted(a.name)} is not under Exhibits. Move it there first.`);
  const after = i.goes_in || null;
  if (after !== null && after !== "appendix" && after !== "upload") return nope("Pick upload (a separate file) or appendix (inside the Word file), or null for the suggestion.");
  if (after === a.goes_in) return nope(after ? `Nothing changed: ${quoted(a.name)} already goes in that way.` : "Nothing changed: nobody had set where it goes.");
  const words = (v: string | null) => (v === "upload" ? "Separate file" : v === "appendix" ? "Inside the Word file" : "The suggestion");
  return {
    says: after === "upload" ? `Send ${quoted(a.name)} to the buyer as a separate file` : after === "appendix" ? `Put ${quoted(a.name)} inside the Word file, on a separate appendix page` : `Hand ${quoted(a.name)} back to the suggested place, a separate file`,
    shows: { document: a.name, before: words(a.goes_in), after: words(after) },
    versions: { [`required_artifacts:${a.required_artifact_id}`]: digest(a.name, a.kind, a.goes_in) },
    from: "buyer_file",
  };
}

const DUE_WORDS: Record<string, string> = { with_bid: "with the bid", on_award: "on award", only_if: "only if" };
const dueWords = (timing: string | null, condition: string | null) => (timing ? `${DUE_WORDS[timing] ?? timing}${timing === "only_if" && condition ? ` ${condition}` : ""}` : "not sorted");

/** D-210: a form's name, when it is due and its case. */
export function formEditPreview(db: Db, i: { rfp_id: string; required_artifact_id: string } & FormEdit): Preview {
  const r = formEditOf(db, i);
  if (!r.ok) return nope(r.message);
  if (!r.changed.length) return nope(`Nothing changed: ${quoted(r.row.name)} already reads that way.`);
  const parts = [
    r.changed.includes("name") ? `rename it ${quoted(r.after.name)}` : null,
    r.changed.includes("timing") || r.changed.includes("condition") ? `make it due ${dueWords(r.after.timing, r.after.condition)}` : null,
  ].filter(Boolean);
  return {
    says: `For ${quoted(r.row.name)}: ${parts.join(" and ")}`,
    shows: { document: r.row.name, before: { name: r.row.name, due: dueWords(r.row.timing, r.row.condition) }, after: { name: r.after.name, due: dueWords(r.after.timing, r.after.condition) } },
    versions: { [`required_artifacts:${r.row.required_artifact_id}`]: digest(r.row.name, r.row.kind, r.row.timing, r.row.condition) },
    from: "buyer_file",
  };
}

/** D-210: a row folded into another as a repeat, back on the list on its own. */
export function formUnmergePreview(db: Db, i: { rfp_id: string; required_artifact_id: string }): Preview {
  const r = unmergeOf(db, i);
  if (!r.ok) return nope(r.message);
  return {
    says: `List ${quoted(r.row.name)} separately from ${quoted(r.keep.name)}`,
    shows: { document: r.row.name, folded_into: r.keep.name },
    versions: { [`required_artifacts:${r.row.required_artifact_id}`]: digest(r.row.name, r.row.merged_into) },
    from: "buyer_file",
  };
}

export function kickoffAnswersPreview(db: Db, i: { rfp_id: string; answers: Record<string, string> }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return nope("That RFP cannot be found.");
  const questions = kickoffQuestions(db);
  const items = questions.map((q) => ({ question: q.text, answer: (i.answers[q.id] ?? "").trim() }));
  const answered = items.filter((it) => it.answer).length;
  if (!answered) return nope("Answer at least one kick-off question, by its id from Plan & assign.");
  const saved = kickoffAnswers(db, i.rfp_id, questions);
  return {
    says: `Save ${answered} of ${questions.length} kick-off answers for ${rfp.name}${saved ? ", in place of the answers saved now" : ""}`,
    shows: { answers: items.filter((it) => it.answer), before: saved?.answers ?? null },
    versions: { [`kickoff:${i.rfp_id}`]: digest(questions, saved?.items ?? null, saved?.recorded_at ?? null) },
  };
}

export function kickoffQuestionsPreview(db: Db, i: { questions: { id: string | null; text: string }[] }): Preview {
  const plan = planQuestions(db, i.questions);
  if (!plan.ok) return nope(plan.error);
  if (!plan.changed) return nope("These are the kick-off questions already. Nothing would change.");
  return {
    says: `Change the kick-off questions every plan asks: ${plan.summary.replace(/\.$/, "").toLowerCase()}`,
    shows: { before: plan.before.map((q) => q.text), after: plan.next.map((q) => q.text) },
    versions: { "policy_values:lists.kickoff_questions": digest(plan.before) },
  };
}

export function assignPreview(db: Db, i: { rfp_id: string; task_id: string; owner_id: string | null }, principal: Pick<Principal, "actor_id">): Preview {
  const task = taskOf(db, i.rfp_id, i.task_id);
  if (!task) return nope(NO_TASK);
  const owner_id = i.owner_id?.trim() || null;
  let to: string;
  if (owner_id) {
    const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, owner_id)).get();
    if (!person && owner_id !== principal.actor_id) return nope("That person is not in the roster. Read who.team on Plan & assign for their id.");
    to = person?.name ?? actorName(owner_id);
  } else {
    to = roleLabel(task.owner_role);
  }
  if ((task.owner_id ?? null) === owner_id) return nope(`${quoted(task.title)} is with ${to} already.`);
  return {
    says: owner_id ? `Give ${quoted(task.title)} to ${to}` : `Give ${quoted(task.title)} back to its role, ${to}`,
    shows: { task: task.title, before: holder(db, task), after: to },
    versions: { [`tasks:${task.task_id}`]: digest(task.title, task.owner_id, task.owner_role) },
  };
}

export function taskStatusPreview(db: Db, i: { rfp_id: string; task_id: string; status: string }): Preview {
  if (!(TASK_STATUS_CHOICES as readonly string[]).includes(i.status)) return nope(`That is not a task status. Use one of ${TASK_STATUS_CHOICES.join(", ")}.`);
  const task = taskOf(db, i.rfp_id, i.task_id);
  if (!task) return nope(NO_TASK);
  if (task.status === i.status) return nope(`${quoted(task.title)} is ${statusWords(i.status)} already.`);
  return {
    says: `Set ${quoted(task.title)} to ${statusWords(i.status)}`,
    shows: { task: task.title, before: statusWords(task.status), after: statusWords(i.status) },
    versions: { [`tasks:${task.task_id}`]: digest(task.title, task.status) },
  };
}

export function addTaskPreview(db: Db, i: { rfp_id: string; title: string; due: string }): Preview {
  if (!rfpRow(db, i.rfp_id)) return nope("That RFP cannot be found.");
  const title = cleanTitle(i.title);
  if (typeof title !== "string") return nope(title.error);
  const due_at = planDay(i.due);
  if (!due_at) return nope("Choose a due date, as YYYY-MM-DD.");
  const late = pastDeadline(db, i.rfp_id, due_at);
  if (late) return nope(late);
  return {
    says: `Add ${quoted(title)} to the plan, due ${plannedDay(due_at)}`,
    shows: { task: title, due: plannedDate(due_at) },
    versions: deadlineVersion(db, i.rfp_id),
  };
}

/** A new name and a new day, as the edit would save them: what changes, or why it can't. */
function edits(db: Db, rfp_id: string, row: { title: string; at: string }, i: { title: string; day: string }, what: "due date" | "date"): { title: string; at: string } | { error: string } {
  const title = cleanTitle(i.title);
  if (typeof title !== "string") return { error: title.error };
  const day = planDay(i.day);
  if (!day) return { error: `Choose a ${what}, as YYYY-MM-DD.` };
  // Only a moved day is checked: a date the model already wrote stays as it was.
  if (day.slice(0, 10) === plannedDate(row.at)) return { title, at: row.at };
  const late = pastDeadline(db, rfp_id, day);
  return late ? { error: late } : { title, at: day };
}

/** "Rename "A" to "B"", "Move "A" to Nov 10", or both. */
function editWords(before: { title: string; at: string }, after: { title: string; at: string }, move: string): string {
  const renamed = before.title !== after.title;
  const moved = before.at !== after.at;
  if (renamed && moved) return `Rename ${quoted(before.title)} to ${quoted(after.title)} and ${move} it to ${plannedDay(after.at)}`;
  if (renamed) return `Rename ${quoted(before.title)} to ${quoted(after.title)}`;
  return `${move.charAt(0).toUpperCase()}${move.slice(1)} ${quoted(before.title)} to ${plannedDay(after.at)}`;
}

export function editTaskPreview(db: Db, i: { rfp_id: string; task_id: string; title: string; due: string }): Preview {
  const task = taskOf(db, i.rfp_id, i.task_id);
  if (!task) return nope(NO_TASK);
  const before = { title: task.title, at: task.due_at };
  const after = edits(db, i.rfp_id, before, { title: i.title, day: i.due }, "due date");
  if ("error" in after) return nope(after.error);
  if (after.title === before.title && after.at === before.at) return nope(`${quoted(task.title)} already has that name and due date. Nothing would change.`);
  return {
    says: editWords(before, after, "move"),
    shows: { task: task.title, before: { title: before.title, due: plannedDate(before.at) }, after: { title: after.title, due: plannedDate(after.at) } },
    versions: { [`tasks:${task.task_id}`]: digest(task.title, task.due_at), ...(after.at !== before.at ? deadlineVersion(db, i.rfp_id) : {}) },
  };
}

export function removeTaskPreview(db: Db, i: { rfp_id: string; task_id: string }): Preview {
  const task = taskOf(db, i.rfp_id, i.task_id);
  if (!task) return nope(NO_TASK);
  if (!canRemoveTask(task)) return nope(`${quoted(task.title)} has started, so it stays on the plan. Set its status to Dropped instead.`);
  return {
    says: `Take ${quoted(task.title)} off the plan`,
    shows: { task: task.title, due: plannedDate(task.due_at), owner: holder(db, task), status: statusWords(task.status) },
    versions: { [`tasks:${task.task_id}`]: digest(task.title, task.status, task.owner_id, task.due_at, task.ai_run_id) },
  };
}

export function editMilestonePreview(db: Db, i: { rfp_id: string; milestone_id: string; title: string; date: string }): Preview {
  const m = milestoneOf(db, i.rfp_id, i.milestone_id);
  if (!m) return nope(NO_MILESTONE);
  const before = { title: m.title, at: m.planned_at };
  const after = edits(db, i.rfp_id, before, { title: i.title, day: i.date }, "date");
  if ("error" in after) return nope(after.error);
  if (after.at !== before.at && m.source_deadline) return nope("This milestone is the submission deadline. Its date moves with the deadline in the RFP's details.");
  if (after.title === before.title && after.at === before.at) return nope(`${quoted(m.title)} already has that name and date. Nothing would change.`);
  return {
    says: editWords(before, after, "move"),
    shows: { milestone: m.title, before: { title: before.title, date: plannedDate(before.at) }, after: { title: after.title, date: plannedDate(after.at) } },
    versions: { [`project_milestones:${m.milestone_id}`]: digest(m.title, m.planned_at), ...(after.at !== before.at ? deadlineVersion(db, i.rfp_id) : {}) },
  };
}

export function milestoneStatusPreview(db: Db, i: { rfp_id: string; milestone_id: string; status: string }): Preview {
  if (!(MILESTONE_STATUS_CHOICES as readonly string[]).includes(i.status)) return nope(`That is not a milestone status. Use one of ${MILESTONE_STATUS_CHOICES.join(", ")}.`);
  const m = milestoneOf(db, i.rfp_id, i.milestone_id);
  if (!m) return nope(NO_MILESTONE);
  if (m.status === i.status) return nope(`${quoted(m.title)} is ${statusWords(i.status)} already.`);
  return {
    says: `Set ${quoted(m.title)} to ${statusWords(i.status)}`,
    shows: { milestone: m.title, before: statusWords(m.status), after: statusWords(i.status) },
    versions: { [`project_milestones:${m.milestone_id}`]: digest(m.title, m.status) },
  };
}

/**
 * "Confirm tier and plan" on Ask's always-human card, offered only where the page offers it: the RFP is
 * pursued and its plan is not being redrawn. A plan not drafted yet, or no tier suggestion, stops nothing (D-545). The suggestion is the card's dashed mark,
 * never picked; the kick-off waiver is asked only while no kick-off answers are recorded, as the page asks it. The card stands
 * on the plan, the tier on record and the one suggested, and the kick-off answers.
 */
/** D-558. Undo of Confirm tier and plan: what goes back, or the one sentence on why it cannot. */
export function unconfirmPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP cannot be found.");
  const refusal = unconfirmRefusal(db, i.rfp_id);
  if (refusal) return nope(refusal);
  const confirm = lastConfirm(db, i.rfp_id)!;
  const back = confirm.record.outcome === "approved" ? "goes back to Plan & assign" : "goes back to the tier it had";
  return {
    says: `Undo Confirm tier and plan for ${rfp.rfp_name}: it ${back}. Drafts stay as they are.`,
    shows: { rfp: rfp.rfp_name, outcome: confirm.record.outcome, back_to: confirm.record.before.lifecycle_state, tier_before: confirm.record.before.support_tier },
    versions: { [`rfp_state:${i.rfp_id}`]: rfp.lifecycle_state, [`plan_confirm:${i.rfp_id}`]: confirm.event_id },
  };
}

export function confirmPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP cannot be found.");
  const t = tierAndPlan(db, rfp);
  const last = t.history[0];
  if (t.approved) return nope(last ? `Confirmed: ${label(last.assigned_tier).toLowerCase()} tier, recorded by ${actorName(last.assigned_by)}. The plan is the plan of record.` : "Confirmed. The plan is the plan of record.");
  if (!t.pursued) return nope("The tier and plan are confirmed once the RFP is pursued.");
  if (t.planRunning && t.milestones.length) return nope(`The plan is being redrawn for the ${label(t.tier ?? t.suggested).toLowerCase()} tier. Confirm it on Plan & assign when it is back.`);
  return {
    says: `Confirm the tier and plan for ${rfp.rfp_name}, under your name`,
    shows: { rfp: rfp.rfp_name, suggested: t.suggested, planned_for: t.planned, milestones: t.milestones.length, tasks: t.tasks.length, kickoff_recorded: !!t.kickoff },
    versions: {
      [`plan:${i.rfp_id}`]: digest(t.milestones.map((m) => m.milestone_id).sort(), t.tasks.map((x) => x.task_id).sort(), t.planned),
      [`support_tier:${i.rfp_id}`]: digest(t.suggested, t.tierRec?.ai_run_id ?? null, t.tier, last?.support_tier_assignment_id ?? null),
      [`kickoff:${i.rfp_id}`]: digest(t.kickoff?.recorded_at ?? null),
      [`rfp_state:${i.rfp_id}`]: rfp.lifecycle_state,
    },
    offers: {
      // A tier already assigned agrees with the record, as the page's form counts it: re-picking it isn't asked why.
      tier: { suggested: t.suggested, ...(rfp.lifecycle_state === "tier_assigned" && t.tier && t.tier !== t.suggested ? { agrees: [t.tier] } : {}) },
      // Kick-off answers on the record: there is no kick-off to waive, and the page doesn't ask why.
      ...(t.kickoff ? { kickoff_waiver_reason: { asked: false } } : {}),
    },
  };
}

/** D-220. The tier on its own, after the plan: the card names what it is now and what it was suggested. */
export function setTierPreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP cannot be found.");
  const t = tierAndPlan(db, rfp);
  if (t.pursued) return nope("The tier is confirmed with the plan on Plan & assign. Confirm them together there.");
  if (!(TIER_CHANGE_STATES as readonly string[]).includes(rfp.lifecycle_state)) {
    return nope(t.approved ? "The package has gone out, so the tier stays as recorded." : "The tier is set once the RFP is pursued.");
  }
  const toDrafting = rfp.lifecycle_state === "planning";
  const last = t.history[0];
  return {
    says: t.tier
      ? `Change ${rfp.rfp_name}'s support tier from ${label(t.tier).toLowerCase()}, under your name`
      : `Record ${rfp.rfp_name}'s support tier, under your name${toDrafting ? ", which moves it into drafting" : ""}`,
    shows: { rfp: rfp.rfp_name, tier: t.tier, suggested: t.suggested, moves_to_drafting: toDrafting },
    versions: {
      [`support_tier:${i.rfp_id}`]: digest(t.suggested, t.tierRec?.ai_run_id ?? null, t.tier, last?.support_tier_assignment_id ?? null),
      [`rfp_state:${i.rfp_id}`]: rfp.lifecycle_state,
    },
    // The tier on record agrees with itself, as the page's form counts it; picking it again is refused, not asked why.
    offers: { tier: { suggested: t.suggested, ...(t.tier && t.tier !== t.suggested ? { agrees: [t.tier] } : {}) } },
  };
}
