import { instantMs } from "@/lib/time/zone";
import { shownNow, teamFeaturesOn } from "@/lib/shell/team-features-on";
import { ClipboardList } from "lucide-react";
import { planGoTo } from "@/lib/decide/plan-go-to";
import Link from "@/components/ui/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { ConfirmTierPlanForm } from "@/components/decide/confirm-tier-plan-form";
import { SetTierForm } from "@/components/decide/set-tier-form";
import { FirstDraftsNote } from "@/components/decide/first-drafts-note";
import { KickoffAnswers } from "@/components/decide/kickoff-answers";
import { AddTask, MilestoneRow, TaskRow } from "@/components/decide/plan-rows";
import { TaskOwnerSelect } from "@/components/decide/task-owner-select";
import { TaskStatusSelect } from "@/components/decide/task-status-select";
import { roleLabel } from "@/components/decide/roles";
import { formatDeadlineTime } from "@/components/rfp/dates";
import { AWARD_FIELD, awardWords } from "@/lib/rfp/award-date";
import { label } from "@/components/rfp/labels";
import { PageFrame } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { StatePill } from "@/components/tsi/state-pill";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { canRemoveTask, PLAN_STATUS_WORDS as WORDS } from "@/lib/decide/task-status";
import { getDb } from "@/lib/domain/db";
import { writingTeam } from "@/lib/write/owners";
import { answeredCount, kickoffPrefill } from "@/lib/decide/kickoff";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { formatDateTime } from "@/components/rfp/dates";
import { AssignOwnersButton } from "@/components/rfp/assign-owners-button";
import { assignOwnerGroup, undoOwnerGroup } from "../drafting/owner-actions";
import type { FormLine } from "@/lib/extract/required-forms-view";
import { EXHIBIT_PLACE_WORDS } from "@/lib/exhibits/exhibit-place";
import { FormEdit } from "@/components/decide/form-edit";
import { ChooseFile } from "@/components/decide/choose-file";
import { exhibitsOf } from "@/lib/exhibits/read";
import { FormMove } from "@/components/decide/form-move";
import type { CitationRef } from "@/lib/extract/requirements-view";
import { Citation } from "@/components/rfp/citation";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { planPage } from "@/lib/decide/plan-page";
import { planPrimary } from "@/lib/decide/plan-primary";
import { WhoIsOnIt } from "@/components/rfp/who-is-on-it";
import { me } from "@/lib/shell/me";
import { monthDay, plannedDay, plannedLateDays } from "@/lib/format/date";
import { lateWords } from "@/lib/rfp/deadline-state";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import {
  moveFormAction,
  editFormAction,
  chooseFileAction,
  exhibitPlaceAction,
  unmergeFormAction,
  runPlanGeneration,
  sortFormsAction,
  submitKickoffAnswers,
  submitKickoffQuestions,
  submitMilestoneEdit,
  submitMilestoneStatus,
  submitNewTask,
  submitTaskEdit,
  submitTaskOwner,
  submitTaskRemoval,
  submitTaskStatus,
  submitTierAndPlan,
  undoTierAndPlan,
  submitTier,
} from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { isClosed } from "@/lib/rfp/lifecycle";

export const metadata = { title: "Plan & assign · Signet" };
export const dynamic = "force-dynamic";

/**
 * A narrow pane drops these first. Below 36rem (a phone, or Ask docked at its widest) the table
 * keeps the task and its status: the owner picker moves under the task's name (plan-rows.tsx) and
 * the due date into the row's edit form.
 */
const UNDER_PICK = "-ml-1 min-w-0 [&_button]:max-w-full pointer-coarse:[&_button]:h-11";
const DROP: Record<string, TableHide> = { Type: "5xl", Starts: "2xl", Effort: "4xl", Due: "xl", Owner: "xl", Status: "xl" };
/**
 * Fixed widths, so the owner picker truncates inside its column and the task name keeps the rest. Below 36rem every column
 * but the name drops and Due, Owner and Status come under it (tables.md › Phone row), so no fixed width sits beside the name.
 */
const WIDTH: Record<string, string> = { Type: "w-28", Owner: "w-40", Starts: "w-24", Due: "w-24", Effort: "w-28", Status: "w-40" };

/**
 * docs/ui/pages/decide.md Plan (WO-UI-24). Sections follow `Project Plan for Kick-off
 * Call.dotx`: header facts, kick-off questions, tasks, forms, the timeline, then the
 * approval that starts drafting. D-066: the kick-off answers are captured here, tasks take a
 * person, and the header reads found extraction values when the RFP's own columns are empty.
 * The template's approvals table is not shown: nothing in the build records those sign-offs.
 * The plan is drafted for the suggested tier once the RFP is pursued, and one act
 * at the top of the page confirms the tier and the plan together.
 */
export default async function PlanPage({ params }: PageProps<"/rfps/[rfp_id]/plan">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  // Late marks read against one clock for the whole page.
  const now = new Date();
  const page = planPage(db, rfp_id, signed, rfpFrameForPage);
  if (!page) notFound();
  const {
    rfp,
    milestones,
    tasks,
    tasksDone,
    forms,
    history,
    tier,
    tierRec,
    suggested,
    planned,
    deadlineMs,
    lastDay,
    canEdit: roleEdits,
    pursued,
    approved,
    planRunning,
    canConfirm,
    canSetTier,
    questions,
    kickoff,
    waived,
    rosterNames,
    owners,
    methodFound,
    dates,
    load,
    sections,
    names,
  } = page;
  // A closed RFP's plan is a record.
  const closed = isClosed(rfp.lifecycle_state);
  // The questions deadline always has a line, so its absence is said; the other dates only when the RFP has them.
  const shownDates = dates.filter((d) => d.field === "questions_deadline" || d.at || d.found);
  const unconfirmedDates = shownDates.filter((d) => !d.at && d.found).length;
  const canEdit = roleEdits && !closed && (await seesRfpEdits(db, rfp_id));
  // D-113, D-536: anyone who edits the plan changes the kick-off questions here.
  const canEditQuestions = canEdit;
  const team = teamFeaturesOn();
  const needsTier = canSetTier && !tier && !closed;
  // Before a pursue decision there is nothing to back-plan, so the plan's act is the way to one.
  const needsPursue = !pursued && !milestones.length && !approved && shownNow(`/rfps/${rfp_id}/decision`) !== null;
  const needsOwner = canEdit && !rfp.opportunity_owner_id && !rfp.rfp_lead_id && !rfp.proposal_writer_ids.length;
  const primary = planPrimary({ canConfirm, needsTier, needsPursue, needsOwner: team && needsOwner, unassigned: load.unowned.questions, hasPlan: milestones.length > 0 });

  const kickoffForm = (
    <KickoffAnswers
      rfpId={rfp_id}
      actorName={signed.name}
      questions={questions}
      recorded={
        kickoff
          ? {
              answers: kickoff.answers,
              retired: kickoff.retired,
              line: `${answeredCount(kickoff.answers)} of ${questions.length} answered. Recorded by ${actorName(kickoff.recorded_by, rosterNames)}, ${monthDay(kickoff.recorded_at)}.`,
            }
          : null
      }
      suggestions={kickoff ? [] : kickoffPrefill(db, rfp_id, questions)}
      submit={submitKickoffAnswers}
      editQuestions={canEditQuestions ? { save: submitKickoffQuestions.bind(null, rfp_id) } : null}
    />
  );
  // D-332: late in the app's one way. Where every open row is late the card's count line says it once and the rows
  // carry no mark (rule 5); where some are, each late row carries the late mark.
  const openTask = (t: (typeof tasks)[number]) => t.status !== "complete" && t.status !== "cancelled";
  const taskLate = new Map(tasks.filter(openTask).flatMap((t) => { const d = plannedLateDays(t.due_at, now); return d === null ? [] : [[t.task_id, lateWords(d)] as const]; }));
  const allTasksLate = taskLate.size > 1 && taskLate.size === tasks.filter(openTask).length;
  const openMilestone = (m: (typeof milestones)[number]) => m.status === "not_started" || m.status === "in_progress" || m.status === "at_risk";
  const milestoneLate = new Map(milestones.filter(openMilestone).flatMap((m) => { const d = plannedLateDays(m.planned_at, now); return d === null ? [] : [[m.milestone_id, lateWords(d)] as const]; }));
  const allMilestonesLate = milestoneLate.size > 1 && milestoneLate.size === milestones.filter(openMilestone).length;
  // Rule 5 for a picker cell (tables.md, D-449 X-33): Status shows its word on every row, in quiet grey at the usual state
  // (D-391), so the count line does not say it again; the tasks that differ keep their pill.
  // The usual state is the one more than half the tasks share (the Table's `columnNorm` rule; that helper is client-side).
  const notStarted = tasks.filter((t) => t.status === "not_started").length;
  const quietStatus = tasks.length < 2 ? undefined : notStarted * 2 > tasks.length ? "not_started" : tasksDone * 2 > tasks.length ? "complete" : undefined;
  const tasksCount = allTasksLate ? (tasksDone ? `${tasksDone} of ${tasks.length} done · ${taskLate.size} late` : taskLate.size === tasks.length ? `${tasks.length} tasks, all late` : `${tasks.length} tasks · ${taskLate.size} late`) : tasksDone ? `${tasksDone} of ${tasks.length} done` : `${tasks.length} tasks`;
  const tasksMeta = tasksCount === `${tasks.length} tasks` ? tasks.length : tasksCount;
  // A task can exist before the plan does (one added by a person or through Ask); the empty plan never hides it.
  const tasksSection = (
    <Card id="tasks-h" title="Proposal gaps and assignments" meta={tasksMeta}>
      <Table fixed inset="card" aria-label="Tasks with owner, dates, effort range and status">
        <TableHeader>
          <TableRow>
            {["Task", "Type", "Owner", "Starts", "Due", "Effort", "Status"].map((h) => (
              <TableHead key={h} numeric={h === "Effort"} hide={DROP[h]} className={WIDTH[h]} norm={h === "Status" && quietStatus ? WORDS[quietStatus] : undefined}>
                {h}
              </TableHead>
            ))}
            {/* Wide enough for More's 44 px press area on a touch screen, inside the card's inset; below 36rem More ends the name's line. */}
            <TableHead hide="xl" className="w-18">
              <span className="sr-only">Row actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tasks.map((t) => {
            // Owner and status: their own columns on a wider pane, under the task's name on a narrow one.
            const ownerSelect = (
              <TaskOwnerSelect
                taskId={t.task_id}
                title={t.title}
                ownerId={t.owner_id}
                roleText={roleLabel(t.owner_role, team)}
                people={owners}
                assign={submitTaskOwner.bind(null, rfp_id)}
              />
            );
            const statusSelect = <TaskStatusSelect taskId={t.task_id} title={t.title} status={t.status} usual={quietStatus} setStatus={submitTaskStatus.bind(null, rfp_id)} />;
            return (
              <TaskRow
                key={t.task_id}
                task={{ task_id: t.task_id, title: t.title, due_at: t.due_at, removable: canRemoveTask(t), late: allTasksLate ? null : (taskLate.get(t.task_id) ?? null), goTo: planGoTo("task", t.task_type, rfp_id) }}
                canEdit={canEdit}
                lastDay={lastDay}
                edit={submitTaskEdit.bind(null, rfp_id)}
                remove={submitTaskRemoval.bind(null, rfp_id)}
                cells={{
                  middle: (
                    <>
                      <TableCell hide="5xl" className="whitespace-nowrap">
                        {label(t.task_type)}
                      </TableCell>
                      <TableCell hide="xl" className="py-0">
                        {ownerSelect}
                      </TableCell>
                      <TableCell hide="2xl" className="whitespace-nowrap">
                        {plannedDay(t.start_at)}
                      </TableCell>
                    </>
                  ),
                  after: (
                    <>
                      <TableCell hide="4xl" numeric className="whitespace-nowrap">
                        {t.effort_hours_low === null || t.effort_hours_high === null ? <span className="text-tertiary">Not estimated</span> : `${t.effort_hours_low} to ${t.effort_hours_high} h`}
                      </TableCell>
                      <TableCell hide="xl" className="py-0 whitespace-nowrap">
                        {statusSelect}
                      </TableCell>
                    </>
                  ),
                  under: (
                    <>
                      {/* Under the name a picker keeps its whole words, and on a touch screen grows to a 44 px press area (layout.md › Hit areas). */}
                      <span className={UNDER_PICK}>{ownerSelect}</span>
                      <span className={UNDER_PICK}>{statusSelect}</span>
                    </>
                  ),
                }}
              />
            );
          })}
        </TableBody>
      </Table>
      {canEdit && (
        <div className="border-t border-divider px-4 py-3">
          <AddTask lastDay={lastDay} add={submitNewTask.bind(null, rfp_id)} />
        </div>
      )}
    </Card>
  );

  // Drawn only once extraction names a form; until then one sentence says where they go.
  const showForms = forms.count > 0 || forms.requirements.length > 0;
  // D-419: the RFP's exhibit files a writer chooses from for a buyer's exhibit.
  const exhibitFiles = canEdit && showForms ? exhibitsOf(db, rfp_id).map((e) => ({ id: e.exhibit_id, name: e.name })) : [];

  return (
    <PageFrame className="gap-card-gap">
      {/* The page's main act sits at the top, where the page opens, not under the timeline. */}
      {canConfirm && (
        <Card id="confirm-h" title="Confirm tier and plan" attrs={{ "data-main-act": "" }} className="scroll-mt-4" bodyClassName="flex max-w-measure flex-col gap-3 p-4">
          {planRunning && milestones.length > 0 ? (
            <p className="text-table text-pretty text-muted-foreground">The plan is being redrawn for the {label(tier ?? suggested).toLowerCase()} tier. Confirm it here when it is back.</p>
          ) : (
            <>
              {(suggested || history[0]) && (
                <div className="flex flex-col gap-1 text-table">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {suggested && (
                    <span>
                      Suggested: <span className="font-semibold">{label(suggested)}</span>
                    </span>
                  )}
                  {tierRec && <ConfidenceMeter value={tierRec.recommendation.confidence} />}
                  {tierRec && (
                    <TextLink href={`?ev=run:${tierRec.ai_run_id}`} scroll={false} className="text-meta">
                      Show the run
                    </TextLink>
                  )}
                </p>
                {tierRec?.recommendation.rationale && <p className="text-pretty text-muted-foreground">{tierRec.recommendation.rationale}</p>}
                {history[0] && (
                  <p className="text-muted-foreground">
                    Recorded: {label(history[0].assigned_tier)}, {actorName(history[0].assigned_by, rosterNames)}, {formatDateTime(history[0].assigned_at)}
                    {history[0].override_flag && ` · different from the suggestion: ${history[0].override_reason}`}
                  </p>
                )}
                </div>
              )}
              {canEdit ? (
                <ConfirmTierPlanForm
                  rfpId={rfp_id}
                  actorName={signed.name}
                  recommendedTier={suggested}
                  plannedTier={milestones.length ? planned : null}
                  assignedTier={rfp.lifecycle_state === "tier_assigned" ? tier : null}
                  held={!!kickoff}
                  submit={submitTierAndPlan}
                  undo={undoTierAndPlan}
                  firstDrafts={<FirstDraftsNote db={db} rfpId={rfp_id} />}
                />
              ) : (
                <WhoCan action="app/rfps/[rfp_id]/plan/actions.ts submitTierAndPlan" act="confirm the tier and plan" />
              )}
            </>
          )}
        </Card>
      )}

      {/* D-220. Past confirming with no tier on record (an RFP the CRM brought in planning): the tier is the page's main act. */}
      {needsTier && (
        <Card id="tier-h" title="Set the support tier" attrs={{ "data-main-act": "" }} className="scroll-mt-4" bodyClassName="flex max-w-measure flex-col gap-3 p-4">
          <p className="text-table text-pretty text-muted-foreground">
            The plan is approved, but no tier is on record.
          </p>
          {canEdit ? (
            <SetTierForm rfpId={rfp_id} actorName={signed.name} recommendedTier={suggested} currentTier={null} toDrafting={rfp.lifecycle_state === "planning"} submit={submitTier} />
          ) : (
            <WhoCan action="app/rfps/[rfp_id]/plan/actions.ts submitTier" act="set the tier" />
          )}
        </Card>
      )}

      <WhoIsOnIt
        rfpId={rfp_id}
        ownerId={rfp.opportunity_owner_id}
        leadId={rfp.rfp_lead_id}
        writerIds={rfp.proposal_writer_ids}
        names={names}
        load={load}
        canChange={canEdit}
        move={
          needsOwner ? (
            <Link href="?assign=1" scroll={false} className={buttonVariants({ variant: primary === "owner" ? "default" : "outline" })}>
              Assign a deal owner and lead
            </Link>
          ) : undefined
        }
        assign={
          canEdit ? (
            <AssignOwnersButton
              rfpId={rfp_id}
              actorName={signed.name}
              total={load.questions}
              unassigned={load.unowned.questions}
              sections={sections}
              people={[{ id: signed.actorId, name: `${signed.name} (you)`, department: null }, ...writingTeam(db).filter((p) => p.id !== signed.personId)]}
              assignGroup={assignOwnerGroup}
              undoGroup={undoOwnerGroup}
              primary={primary === "assign"}
            />
          ) : undefined
        }
      />

      <Card
        id="plan-h"
        title={<span className="whitespace-nowrap">Project plan</span>}
        bodyClassName="flex flex-col gap-4 p-4"
        meta={
          milestones.length
            ? `${milestones.length} milestones · ${tasks.length} tasks, back-planned from the deadline`
            : pursued
              ? suggested
                ? "Back-planned from the deadline for the suggested tier"
                : "Back-planned from the deadline"
              : "Drafted for the suggested tier once the RFP is pursued"
        }
        actions={
          // Drafting the plan and the pursue decision are a writer's.
          !canEdit ? undefined : needsPursue ? (
            <Link href={`/rfps/${rfp_id}/decision#pursue-h`} className={buttonVariants({ variant: primary === "pursue" ? "default" : "outline" })}>
              Record pursue decision
            </Link>
          ) : (
            <ActionButton
              rfpId={rfp_id}
              run={runPlanGeneration}
              what="plan"
              label={milestones.length ? "Draft the plan again" : "Draft the plan"}
              busyLabel={tier || suggested ? "Back-planning from the deadline" : "Suggesting a tier and back-planning"}
              running={planRunning}
              variant={primary === "draft" ? "default" : "outline"}
              hint={milestones.length ? "Replaces the current plan" : undefined}
            />
          )
        }
      >
      {/* Client, deadline and tier are the header's; only what the plan itself rests on is here. */}
      <dl className="grid gap-x-8 gap-y-3 text-table @md:grid-cols-2">
        {/* D-259: the buyer's dates around the deadline. One found and not confirmed reads as a suggestion; Fields is where a person confirms it. */}
        <div>
          <dt className="flex items-baseline justify-between gap-3 text-meta">
            <span className="text-muted-foreground">Key dates</span>
            <TextLink href={`/rfps/${rfp_id}/qa`}>Buyer Q&A</TextLink>
          </dt>
          <dd>
            <ul className="grid gap-1">
              {shownDates.map((d) => (
                <li key={d.field} className="flex flex-wrap gap-x-3">
                  <span className="w-32 shrink-0 text-muted-foreground">{d.label}</span>
                  {d.at ? (
                    <span>{d.field === AWARD_FIELD ? awardWords(d.at, rfp.submission_timezone) : formatDeadlineTime(d.at, rfp.submission_timezone)}</span>
                  ) : d.found ? (
                    <span>
                      {d.field === AWARD_FIELD ? awardWords(d.found, rfp.submission_timezone) : d.foundAt ? formatDeadlineTime(d.foundAt, rfp.submission_timezone) : d.found}
                      <span className="text-meta text-muted-foreground"> · found, not confirmed</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">No deadline for questions</span>
                  )}
                </li>
              ))}
            </ul>
          </dd>
          {unconfirmedDates > 0 && (
            <dd className="mt-2 grid gap-0.5 text-meta">
              <span className="text-muted-foreground">
                {unconfirmedDates === 1 ? "One date was found" : `${unconfirmedDates} dates were found`} in the package. Today reminds you once someone confirms it.
              </span>
              <TextLink href={`/rfps/${rfp_id}/extraction`}>Confirm on Fields</TextLink>
            </dd>
          )}
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Submission method</dt>
          <dd>
            <span className={cn(!rfp.submission_method.length && !methodFound && "text-muted-foreground")}>
              {rfp.submission_method.length ? rfp.submission_method.map((m) => label(m)).join(", ") : (methodFound ?? "Not in the package")}
              {!rfp.submission_method.length && methodFound && <span className="text-meta text-muted-foreground"> · found, not confirmed</span>}
            </span>
          </dd>
        </div>
      </dl>
      {/* X-3: the dates come first, as the card's first row. Once there is nothing to confirm, where the plan stands is one line here. The tier is the header's, and changing it is Decision's (Support tier). */}
      {milestones.length > 0 && !canConfirm && (
        <p className="text-table text-pretty text-muted-foreground">
          {/* The first tier is set here; changing one on record is Decision's (D-220) until the package goes out, so the act's route points there from here. The link alone, where it is offered (D-363). */}
          {approved && tier && canSetTier && shownNow(`/rfps/${rfp_id}/decision`) ? (
            <TextLink inline href={`/rfps/${rfp_id}/decision#s-tier`}>
              Change the tier on Decision
            </TextLink>
          ) : approved ? (
            "The plan is the plan of record."
          ) : (
            "The tier and plan are confirmed once the RFP is pursued."
          )}
        </p>
      )}

      {milestones.length === 0 ? (
        <EmptyState icon={ClipboardList}
          variant="panel"
          className="border-t border-divider pb-0"
          title={planRunning ? "The plan is being drafted" : closed ? "No plan was drafted" : "No plan yet"}
          body={
            planRunning
              ? "It is back-planned from the deadline for the suggested tier. You can confirm the tier now; the plan shows here when it is back."
              : closed
                ? "This RFP closed before a plan was drafted."
                : pursued
                ? `Draft it${suggested ? " for the suggested tier" : ""}, or confirm the tier without one. The submission milestone is the deadline itself.`
                : "The plan is drafted for the suggested tier once the RFP is pursued."
          }
        />
      ) : null}
      </Card>
      {milestones.length === 0 && tasks.length > 0 && tasksSection}
      {milestones.length === 0 ? null : (
        <>
          {waived === null ? (
            <Card id="kickoff-h" title="Kick-off questions" bodyClassName="p-4">
              {kickoffForm}
            </Card>
          ) : (
            <Card id="kickoff-h" title="Kick-off questions" meta={`Waived${waived ? `: ${waived}` : ""}`} bodyClassName="px-4 py-3">
              <details className="group/kickoff">
                <summary className="w-fit cursor-pointer list-none rounded-xs text-table outline-none select-none focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                  <span className="prose-link group-open/kickoff:hidden">Show the questions</span>
                  <span className="prose-link hidden group-open/kickoff:inline">Hide the questions</span>
                </summary>
                <div className="mt-3">{kickoffForm}</div>
              </details>
            </Card>
          )}

          {tasksSection}

          <div className={cn("grid items-start gap-card-gap", showForms && "@4xl:grid-cols-2")}>
          {showForms && <Card id="forms-h" title="Forms and exhibits" meta={forms.count || undefined} bodyClassName="flex flex-col gap-3 p-4">
            <>
                {/* D-167, D-246: rows sorted under older rules get read again on request. */}
                {forms.stale > 0 && canEdit && (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <p className="text-table text-pretty text-muted-foreground">
                      {forms.stale === 1 ? "1 was" : `${forms.stale} were`} sorted by an older read. Sort again, or change one by hand.
                    </p>
                    <ActionButton rfpId={rfp_id} run={sortFormsAction} label="Sort again" busyLabel="Reading where each one is asked for" failure="They were not sorted" />
                  </div>
                )}
                {/* D-150, D-167: forms to complete, then exhibits to attach, each grouped by when it is due. */}
                {forms.lists.map((l) => (
                  <div key={l.key} className="flex flex-col gap-2">
                    <div className="flex flex-col gap-0.5">
                      <h3 className="text-table font-semibold">
                        {l.title} <span className="font-normal text-muted-foreground tabular-nums">{l.count}</span>
                      </h3>
                      <p className="text-meta text-muted-foreground">
                        {l.key === "form" ? "The RFP's own documents to complete as provided, usually signed, and return." : "Each goes to the buyer as a separate file unless it says otherwise."}
                      </p>
                    </div>
                    {l.groups.map((g) => (
                      <div key={g.key} className="flex flex-col gap-1">
                        <h4 className="text-meta font-semibold text-muted-foreground">
                          {g.title} <span className="font-normal tabular-nums">{g.forms.length}</span>
                        </h4>
                        <FormList
                          forms={g.forms}
                          move={canEdit ? { label: l.key === "form" ? "Move to exhibits" : "Move to forms", to: l.key === "form" ? "document" : "form" } : null}
                          edit={canEdit}
                          rfp_id={rfp_id}
                          files={exhibitFiles}
                        />
                      </div>
                    ))}
                  </div>
                ))}
                {forms.unsortedForms.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                      <h3 className="text-meta font-semibold text-muted-foreground">
                        Not sorted yet <span className="font-normal tabular-nums">{forms.unsortedForms.length}</span>
                      </h3>
                      {canEdit && <ActionButton rfpId={rfp_id} run={sortFormsAction} label="Sort these forms" busyLabel="Reading where each form is asked for" failure="The forms were not sorted" />}
                    </div>
                    <FormList forms={forms.unsortedForms} move={null} edit={canEdit} rfp_id={rfp_id} files={exhibitFiles} />
                  </div>
                )}
                {forms.requirements.length > 0 && (
                  <details className="text-meta text-muted-foreground">
                    <summary className="w-fit cursor-pointer rounded-xs outline-none select-none focus-visible:focus-ring">
                      {forms.requirements.length === 1 ? "1 is a requirement, not a form" : `${forms.requirements.length} are requirements, not forms`}
                    </summary>
                    <ul className="mt-1.5 flex flex-col gap-1.5 text-table">
                      {forms.requirements.map((a) => (
                        <li key={a.id} className="flex items-start justify-between gap-3">
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-pretty text-foreground">{a.name}</span>
                            <FormSource refs={a.citations} />
                          </span>
                          {canEdit && <FormMove label="Move to exhibits" move={moveFormAction.bind(null, rfp_id, a.id, "document")} />}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1.5">
                      Nothing to send for these. They stay under{" "}
                      <TextLink inline href={`/rfps/${rfp_id}/requirements?filter=artifacts`}>Forms and exhibits</TextLink>, where you can take one off the list.
                    </p>
                  </details>
                )}
              </>
          </Card>}
          <Card id="timeline-h" title="Milestones" meta={allMilestonesLate ? `${milestones.length} milestones${milestoneLate.size === milestones.length ? ", all late" : ` · ${milestoneLate.size} late`}` : milestones.length} bodyClassName="px-4 py-2">
            <ol className="flex flex-col text-table">
              {milestones.map((m) => (
                <MilestoneRow
                  key={m.milestone_id}
                  milestone={{
                    milestone_id: m.milestone_id,
                    title: m.title,
                    planned_at: m.planned_at,
                    status: m.status,
                    source_deadline: m.source_deadline,
                    roleText: m.owner_role ? roleLabel(m.owner_role, team) : null,
                    afterDeadline: deadlineMs !== null && instantMs(m.planned_at) > deadlineMs,
                    late: allMilestonesLate ? null : (milestoneLate.get(m.milestone_id) ?? null),
                    goTo: planGoTo("milestone", m.milestone_type, rfp_id),
                  }}
                  canEdit={canEdit}
                  lastDay={lastDay}
                  edit={submitMilestoneEdit.bind(null, rfp_id)}
                  setStatus={submitMilestoneStatus.bind(null, rfp_id)}
                />
              ))}
            </ol>
          </Card>
          {!showForms && (
            <p className="text-table text-pretty text-muted-foreground">
              No named forms found. TSI&rsquo;s own files are on <TextLink inline href={`/rfps/${rfp_id}/exhibits`}>Exhibits</TextLink>.
            </p>
          )}
          </div>
        </>
      )}
    </PageFrame>
  );
}

/** D-150: where a form is asked for, "From Solicitation.pdf · page 7", each opening in the evidence panel. */
/** One group's rows: the name, the case when only if, where it was asked for, and whether it is in the package. */
function FormList({ forms, move, edit, rfp_id, files }: { forms: FormLine[]; move: { label: string; to: "form" | "document" } | null; edit: boolean; rfp_id: string; files: Array<{ id: string; name: string }> }) {
  return (
    <ul className="flex flex-col text-table">
      {forms.map((a) => (
        <li key={a.id} data-row={a.id} className="flex items-start justify-between gap-3 border-b border-border py-1.5 last:border-0">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-pretty">{a.name}</span>
            {a.condition && <span className="text-meta text-muted-foreground">{a.condition.charAt(0).toUpperCase() + a.condition.slice(1)}</span>}
            {/* D-210: what the sort folded in as a repeat, so a wrong fold can be seen and separated. */}
            {a.merged.length > 0 && <span className="text-meta text-muted-foreground">Also asked as {a.merged.map((m) => `“${m.name}”`).join(", ")}</span>}
            <FormSource refs={a.citations} />
            {/* D-419: an exhibit goes as a separate file unless a person put it inside the Word file; the card says the usual way once. */}
            {a.place?.value === "appendix" && (
              <span className="text-meta text-pretty text-muted-foreground">
                {EXHIBIT_PLACE_WORDS.appendix} · {a.place.from === "own" ? `set by ${a.place.by ?? "a person"}` : "suggested"}
              </span>
            )}
            {a.place?.value === "upload" && a.file_name && <span className="text-meta text-pretty text-muted-foreground break-words">File: {a.file_name}</span>}
            {(edit || move) && (
              <span className={cn("flex flex-wrap items-center gap-1 pt-0.5", edit ? "-ml-1.5" : "-ml-2")}>
                {/* D-419: a separate file with no file yet has one main act, "Choose its file". */}
                {edit && a.place?.value === "upload" && (
                  <ChooseFile exhibit={a.name} files={files} chosen={a.file_exhibit_id} hasFile={Boolean(a.file_name)} exhibitsHref={`/rfps/${rfp_id}/exhibits`} choose={chooseFileAction.bind(null, rfp_id, a.id)} />
                )}
                {edit && (
                  <FormEdit
                    name={a.name}
                    timing={a.timing}
                    caseWords={a.case_words}
                    merged={a.merged}
                    save={editFormAction.bind(null, rfp_id, a.id)}
                    separate={unmergeFormAction.bind(null, rfp_id)}
                    place={a.place ? { value: a.place.value, move: exhibitPlaceAction.bind(null, rfp_id, a.id, a.place.value === "upload" ? "appendix" : "upload") } : undefined}
                  />
                )}
                {move && <FormMove label={move.label} move={moveFormAction.bind(null, rfp_id, a.id, move.to)} />}
              </span>
            )}
          </span>
          <StatePill done={a.provided} className="shrink-0">{a.provided ? "In the package" : "Not provided"}</StatePill>
        </li>
      ))}
    </ul>
  );
}

function FormSource({ refs }: { refs: CitationRef[] }) {
  const seen = new Set<string>();
  const shown = refs.filter((r) => !seen.has(r.label) && seen.add(r.label)).slice(0, 3);
  if (!shown.length) return <span className="text-meta text-tertiary">No source cited</span>;
  return (
    <span className="text-meta text-muted-foreground">
      From{" "}
      {shown.map((r, i) => (
        <Fragment key={r.id}>
          {i > 0 && ", "}
          <Citation packageItemId={r.package_item_id} locator={r.locator}>
            {r.label}
          </Citation>
        </Fragment>
      ))}
    </span>
  );
}
