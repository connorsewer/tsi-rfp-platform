import { and, asc, eq, sql } from "drizzle-orm";
import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { ConfirmTierPlanForm } from "@/components/decide/confirm-tier-plan-form";
import { FirstDraftsNote } from "@/components/decide/first-drafts-note";
import { KickoffAnswers } from "@/components/decide/kickoff-answers";
import { AddTask, MilestoneRow, TaskRow } from "@/components/decide/plan-rows";
import { TaskOwnerSelect } from "@/components/decide/task-owner-select";
import { TaskStatusSelect } from "@/components/decide/task-status-select";
import { roleLabel } from "@/components/decide/roles";
import { formatDeadlineTime, dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { PageFrame, SectionHeading } from "@/components/tsi/page-header";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { canRemoveTask } from "@/lib/decide/task-status";
import { dayInZone, readInstant, zoneOr } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { planFor, planTier } from "@/lib/decide/plan";
import { kickoffQuestions } from "@/lib/decide/kickoff-questions";
import { answeredCount, foundField, kickoffAnswers, kickoffPrefill, kickoffWaiver } from "@/lib/decide/kickoff";
import { TIER_DELIVERABLES, latestTierRecommendation, tierHistory } from "@/lib/decide/tier";
import { latestPackage } from "@/lib/decide/context";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { formatDateTime } from "@/components/rfp/dates";
import { people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { outlineFor } from "@/lib/write/answers";
import { AssignOwnersButton } from "@/components/rfp/assign-owners-button";
import { assignOwnerGroup, fillOwnersFromDomains, undoOwnerGroup } from "../drafting/owner-actions";
import { requiredFormsView, type FormLine } from "@/lib/extract/required-forms-view";
import { FormMove } from "@/components/decide/form-move";
import type { CitationRef } from "@/lib/extract/requirements-view";
import { Citation } from "@/components/rfp/citation";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { rfpAssignments } from "@/lib/rfp/assignments";
import { WhoIsOnIt } from "@/components/rfp/who-is-on-it";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { isoOrNull } from "@/lib/extract/metadata";
import { monthDay, plannedDay } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import {
  moveFormAction,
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
} from "./actions";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Plan & assign · TSI RFX" };
export const dynamic = "force-dynamic";

/** On a phone the task table keeps the task, its owner, its due date and its status. */
// A narrow pane drops these first (IX-47), so Task, Owner, Due and Status keep their room.
const DROP: Record<string, TableHide> = { Type: "3xl", Starts: "2xl", Effort: "4xl" };

const APPROVED_STATES = ["planning", "drafting", "owner_review", "domain_review", "final_qa", "submission_ready", "submitted", "awaiting_outcome"];

/**
 * docs/ui/pages/decide.md Plan (WO-UI-24). Sections follow `Project Plan for Kick-off
 * Call.dotx`: header facts, kick-off questions, tasks, forms, the timeline, then the
 * approval that starts drafting. D-066: the kick-off answers are captured here, tasks take a
 * person, and the header reads found extraction values when the RFP's own columns are empty.
 * The template's approvals table is not shown: nothing in the build records those sign-offs.
 * AI plan 3.5: the plan is drafted for the suggested tier once the RFP is pursued, and one act
 * at the top of the page confirms the tier and the plan together (audit A5-09).
 */
export default async function PlanPage({ params }: PageProps<"/rfps/[rfp_id]/plan">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();
  const { milestones, tasks } = planFor(db, rfp_id);
  const tasksDone = tasks.filter((t) => t.status === "complete").length;
  const forms = requiredFormsView(db, rfp_id);
  const history = tierHistory(db, rfp_id);
  const tier = rfp.support_tier ?? history[0]?.assigned_tier ?? null;
  const tierRec = latestTierRecommendation(db, rfp_id);
  const suggested = tierRec?.recommendation.recommended_tier ?? latestPackage(db, rfp_id)?.recommended_support_tier ?? null;
  const planned = planTier(db, rfp_id) ?? tier;
  const shownTier = tier ?? planned ?? suggested;
  // The header's reading of the deadline, offset included, so the two never disagree.
  const deadlineSource = rfpFrameForPage(db, rfp_id)?.deadlineSource ?? null;
  const deadlineMs = rfp.submission_deadline ? Date.parse(rfp.submission_deadline) : null;
  // AE-2: the deadline day on the RFP's clock is the latest day a plan date picker offers.
  const deadlineAt = readInstant(rfp.submission_deadline, rfp.submission_timezone);
  const lastDay = deadlineAt ? dayInZone(deadlineAt, zoneOr(rfp.submission_timezone)) : null;
  // A viewer sees the plan without the row menus; the acts refuse them anyway.
  const canEdit = signed.role !== "viewer";
  const pursued = rfp.lifecycle_state === "pursue_approved" || rfp.lifecycle_state === "tier_assigned";
  const approved = APPROVED_STATES.includes(rfp.lifecycle_state);
  const planRunning = isJobLive(latestStepJob(db, rfp_id, "plan"));
  const canConfirm = pursued && milestones.length > 0 && !!suggested;
  // D-113: the questions every plan asks; a super admin changes them here.
  const questions = kickoffQuestions(db);
  const kickoff = kickoffAnswers(db, rfp_id, questions);
  // Nikki 8 Oct: a waived kick-off folds to one line; the questions stay one click away.
  const waived = kickoff ? null : kickoffWaiver(db, rfp_id);
  const canEditQuestions = await seesSuperAdminEdits();
  const roster = db.select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all();
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));
  const owners = [{ id: signed.actorId, name: `${signed.name} (you)` }, ...roster];
  // Found in the package but not yet on the RFP: read as a suggestion, not as fact.
  const methodFound = rfp.submission_method.length ? null : foundField(db, rfp_id, "submission_method");
  const questionsFound = rfp.questions_deadline ? null : foundField(db, rfp_id, "questions_deadline");
  const questionsFoundAt = questionsFound ? isoOrNull(questionsFound, rfp.submission_timezone) : null;

  const load = rfpAssignments(db, rfp_id);
  // Audit A5-09: the bulk owner sheet groups questions by section, as the Answers list does.
  // D-174: by the RFP's own headings once it has them.
  const outline = outlineFor(db, rfp_id);
  const sections = [
    ...db
      .select({ requirement_id: requirements.requirement_id, source_label: requirements.source_label })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
      .orderBy(asc(requirements.ordinal), sql`rowid`)
      .all()
      .reduce((m, q) => m.set(outline.section(q), (m.get(outline.section(q)) ?? 0) + 1), new Map<string, number>()),
  ].map(([section, count]) => ({ section, count }));
  const names = new Map([[signed.actorId, signed.name], ...rosterNames]);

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
  return (
    <PageFrame>
      {/* Audit A5-09: the page's main act sits at the top, where the page opens, not under the timeline. */}
      {milestones.length > 0 && (
        <section aria-labelledby="confirm-h" className="flex max-w-measure scroll-mt-4 flex-col gap-3">
          <SectionHeading id="confirm-h" title="Confirm tier and plan" />
          {canConfirm && planRunning ? (
            <p className="text-table text-pretty text-muted-foreground">The plan is being redrawn for the {label(tier ?? suggested).toLowerCase()} tier. Confirm it here when it&rsquo;s back.</p>
          ) : canConfirm ? (
            <>
              <div className="flex flex-col gap-1 text-table">
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    Suggested: <span className="font-semibold">{label(suggested)}</span>
                  </span>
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
                    {history[0].override_flag && ` · over the suggestion: ${history[0].override_reason}`}
                  </p>
                )}
              </div>
              <ConfirmTierPlanForm
                rfpId={rfp_id}
                actorName={signed.name}
                recommendedTier={suggested!}
                plannedTier={planned}
                assignedTier={rfp.lifecycle_state === "tier_assigned" ? tier : null}
                held={!!kickoff}
                submit={submitTierAndPlan}
                firstDrafts={<FirstDraftsNote db={db} rfpId={rfp_id} />}
              />
            </>
          ) : (
            <p className="text-table text-muted-foreground">
              {approved && history[0]
                ? `Confirmed: ${label(history[0].assigned_tier).toLowerCase()} tier, recorded by ${actorName(history[0].assigned_by, rosterNames)}. The plan is the plan of record.`
                : approved
                  ? "Confirmed. The plan is the plan of record."
                  : "The tier and plan are confirmed once the RFP is pursued."}
            </p>
          )}
        </section>
      )}

      <WhoIsOnIt
        rfpId={rfp_id}
        ownerId={rfp.opportunity_owner_id}
        leadId={rfp.rfp_lead_id}
        writerIds={rfp.proposal_writer_ids}
        names={names}
        load={load}
        assign={
          canEdit ? (
            <AssignOwnersButton
              rfpId={rfp_id}
              actorName={signed.name}
              total={load.questions}
              unassigned={load.unowned}
              sections={sections}
              people={[{ id: signed.actorId, name: `${signed.name} (you)`, department: null }, ...roster]}
              assignGroup={assignOwnerGroup}
              undoGroup={undoOwnerGroup}
              fill={fillOwnersFromDomains}
            />
          ) : undefined
        }
      />

      <SectionHeading
        title={<span className="whitespace-nowrap">Project plan</span>}
        meta={
          milestones.length
            ? `${milestones.length} milestones · ${tasks.length} tasks, back-planned from the deadline${planned ? ` for ${label(planned).toLowerCase()}` : ""}`
            : pursued
              ? "Back-planned from the deadline for the suggested tier"
              : "Drafted for the suggested tier once the RFP is pursued"
        }
        actions={
          // Audit RF-14 (P2): before a pursue decision there is nothing to back-plan, so the primary is the way to one.
          !pursued && !milestones.length && !approved ? (
            <Link href={`/rfps/${rfp_id}/decision#pursue-h`} className={buttonVariants({ variant: "default" })}>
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
              variant={milestones.length ? "outline" : "default"}
              hint={milestones.length ? "Replaces the current plan" : undefined}
            />
          )
        }
      />

      <dl className="grid gap-x-8 gap-y-3 text-table @2xl:grid-cols-4 @md:grid-cols-2">
        <div>
          <dt className="text-meta text-muted-foreground">Client</dt>
          <dd>{rfp.issuer_name}</dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Due date</dt>
          <dd className="font-semibold tabular-nums">{formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, deadlineSource)}</dd>
          <dd className="text-meta text-muted-foreground">{dueInLabel(rfp.submission_deadline, undefined, rfp.submission_timezone)}</dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Clarifying question deadline</dt>
          <dd className={cn(!rfp.questions_deadline && !questionsFound && "text-muted-foreground")}>
            {rfp.questions_deadline
              ? formatDeadlineTime(rfp.questions_deadline, rfp.submission_timezone)
              : questionsFound
                ? questionsFoundAt
                  ? formatDeadlineTime(questionsFoundAt, rfp.submission_timezone)
                  : questionsFound
                : "Not in the package"}
          </dd>
          {questionsFound && <dd className="text-meta text-muted-foreground">Found in the package, not yet confirmed</dd>}
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Submission method and tier</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            <span className={cn(!rfp.submission_method.length && !methodFound && "text-muted-foreground", methodFound && "underline decoration-dotted underline-offset-2")} title={methodFound ? "Found in the package, not yet confirmed" : undefined}>
              {rfp.submission_method.length ? rfp.submission_method.map((m) => label(m)).join(", ") : (methodFound ?? "Not in the package")}
            </span>
            {shownTier ? <Tag>{label(shownTier)}</Tag> : <span className="text-muted-foreground">· no tier</span>}
            {!tier && shownTier && <SuggestedTag />}
          </dd>
          {shownTier && <dd className="text-meta text-muted-foreground">{TIER_DELIVERABLES[shownTier].length} deliverables at this tier</dd>}
        </div>
      </dl>

      {milestones.length === 0 ? (
        <EmptyState
          variant="panel"
          title={planRunning ? "The plan is being drafted" : "No plan yet"}
          body={
            planRunning
              ? "It's back-planned from the deadline for the suggested tier. You confirm the tier and the plan together when it's back."
              : pursued
                ? "Draft it for the suggested tier. The submission milestone is the deadline itself."
                : "The plan is drafted for the suggested tier once the RFP is pursued."
          }
        />
      ) : (
        <>
          {waived === null ? (
            <section aria-labelledby="kickoff-h" className="flex flex-col gap-3">
              <SectionHeading id="kickoff-h" title="Kick-off questions" />
              {kickoffForm}
            </section>
          ) : (
            <details className="group/kickoff">
              <summary className="flex w-fit cursor-pointer list-none items-baseline gap-2 rounded-xs outline-none select-none focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                <h2 className="text-title-sm font-semibold">Kick-off questions</h2>
                <span className="text-meta text-muted-foreground">
                  Waived{waived ? `: ${waived}` : ""} <span className="text-link group-open/kickoff:hidden">Show</span>
                </span>
              </summary>
              <div className="mt-3">{kickoffForm}</div>
            </details>
          )}

          <section aria-labelledby="tasks-h" className="flex flex-col gap-3">
            <SectionHeading id="tasks-h" title="Proposal gaps and assignments" meta={tasksDone ? `${tasksDone} of ${tasks.length} done` : tasks.length} />
            <Table frameClassName="border-t border-border" aria-label="Tasks with owner, dates, effort range and status">
              <TableHeader>
                <TableRow>
                  {["Task", "Type", "Owner", "Starts", "Due", "Effort", "Status"].map((h) => (
                    <TableHead key={h} numeric={h === "Effort"} hide={DROP[h]}>
                      {h}
                    </TableHead>
                  ))}
                  <TableHead className="w-9">
                    <span className="sr-only">Row actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.map((t) => (
                  <TaskRow
                    key={t.task_id}
                    task={{ task_id: t.task_id, title: t.title, due_at: t.due_at, removable: canRemoveTask(t) }}
                    canEdit={canEdit}
                    lastDay={lastDay}
                    edit={submitTaskEdit.bind(null, rfp_id)}
                    remove={submitTaskRemoval.bind(null, rfp_id)}
                    cells={{
                      middle: (
                        <>
                          <TableCell hide="3xl" className="whitespace-nowrap">
                            {label(t.task_type)}
                          </TableCell>
                          <TableCell className="py-0">
                            <TaskOwnerSelect
                              taskId={t.task_id}
                              title={t.title}
                              ownerId={t.owner_id}
                              roleText={roleLabel(t.owner_role)}
                              people={owners}
                              assign={submitTaskOwner.bind(null, rfp_id)}
                            />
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
                          <TableCell className="py-0 whitespace-nowrap">
                            <TaskStatusSelect taskId={t.task_id} title={t.title} status={t.status} setStatus={submitTaskStatus.bind(null, rfp_id)} />
                          </TableCell>
                        </>
                      ),
                    }}
                  />
                ))}
              </TableBody>
            </Table>
            {canEdit && <AddTask lastDay={lastDay} add={submitNewTask.bind(null, rfp_id)} />}
          </section>

          <section aria-labelledby="forms-h" className="flex max-w-measure flex-col gap-3">
            <SectionHeading id="forms-h" title="Forms and exhibits" meta={forms.count || undefined} />
            {forms.count === 0 && !forms.requirements.length ? (
              <p className="text-table text-pretty text-muted-foreground">Extraction found no named forms. The kick-off call is where signature, copy count and seal requirements get written down.</p>
            ) : (
              <>
                {/* D-167: rows read before forms and exhibits were told apart get read again on request. */}
                {forms.stale > 0 && canEdit && (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <p className="text-table text-pretty text-muted-foreground">
                      {forms.stale === 1 ? "1 was" : `${forms.stale} were`} sorted before forms and exhibits were told apart. Move one by hand, or sort again.
                    </p>
                    <ActionButton rfpId={rfp_id} run={sortFormsAction} label="Sort again" busyLabel="Reading where each one is asked for" failure="They weren't sorted" />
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
                        {l.key === "form" ? "The RFP's own documents to complete as provided, usually signed, and return." : "Information TSI provides to meet a requirement, as a separate document or in the response."}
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
                          rfp_id={rfp_id}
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
                      {canEdit && <ActionButton rfpId={rfp_id} run={sortFormsAction} label="Sort these forms" busyLabel="Reading where each form is asked for" failure="The forms weren't sorted" />}
                    </div>
                    <FormList forms={forms.unsortedForms} move={null} rfp_id={rfp_id} />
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
                      <TextLink href={`/rfps/${rfp_id}/requirements?filter=artifacts`}>Forms and exhibits</TextLink>, where you can take one off the list.
                    </p>
                  </details>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="timeline-h" className="flex max-w-measure flex-col gap-3">
            <SectionHeading id="timeline-h" title="Timeline" />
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
                    roleText: m.owner_role ? roleLabel(m.owner_role) : null,
                    late: deadlineMs !== null && Date.parse(m.planned_at) > deadlineMs,
                  }}
                  canEdit={canEdit}
                  lastDay={lastDay}
                  edit={submitMilestoneEdit.bind(null, rfp_id)}
                  setStatus={submitMilestoneStatus.bind(null, rfp_id)}
                />
              ))}
            </ol>
          </section>

        </>
      )}
    </PageFrame>
  );
}

/** D-150: where a form is asked for, "From Solicitation.pdf · page 7", each opening in the evidence panel. */
/** One group's rows: the name, the case when only if, where it was asked for, and whether it is in the package. */
function FormList({ forms, move, rfp_id }: { forms: FormLine[]; move: { label: string; to: "form" | "document" } | null; rfp_id: string }) {
  return (
    <ul className="flex flex-col text-table">
      {forms.map((a) => (
        <li key={a.id} className="flex items-start justify-between gap-3 border-b border-border py-1.5 last:border-0">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-pretty">{a.name}</span>
            {a.condition && <span className="text-meta text-muted-foreground">{a.condition.charAt(0).toUpperCase() + a.condition.slice(1)}</span>}
            <FormSource refs={a.citations} />
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1">
            <StatePill done={a.provided}>{a.provided ? "In the package" : "Not provided"}</StatePill>
            {move && <FormMove label={move.label} move={moveFormAction.bind(null, rfp_id, a.id, move.to)} />}
          </span>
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
