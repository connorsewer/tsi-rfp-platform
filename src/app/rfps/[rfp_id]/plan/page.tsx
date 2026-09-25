import { eq } from "drizzle-orm";
import { Flag, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { ApprovePlanForm } from "@/components/decide/approve-plan-form";
import { KickoffAnswers } from "@/components/decide/kickoff-answers";
import { TaskOwnerSelect } from "@/components/decide/task-owner-select";
import { TaskStatusSelect } from "@/components/decide/task-status-select";
import { roleLabel } from "@/components/decide/roles";
import { formatDeadlineTime, dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { PageFrame, SectionHeading } from "@/components/tsi/page-header";
import { EmptyState } from "@/components/tsi/empty-state";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type TableHide } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { KICKOFF_QUESTIONS, planFor } from "@/lib/decide/plan";
import { answeredCount, foundField, kickoffAnswers, kickoffPrefill } from "@/lib/decide/kickoff";
import { TIER_DELIVERABLES, tierHistory } from "@/lib/decide/tier";
import { people, required_artifacts, rfp_opportunities } from "@/lib/domain/schema";
import { rfpFrame } from "@/lib/rfp/frame";
import { rfpAssignments } from "@/lib/rfp/assignments";
import { WhoIsOnIt } from "@/components/rfp/who-is-on-it";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { isoOrNull } from "@/lib/extract/metadata";
import { monthDay, plannedDay } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { runPlanGeneration, submitKickoffAnswers, submitPlanApproval, submitTaskOwner, submitTaskStatus } from "./actions";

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
 */
export default async function PlanPage({ params }: PageProps<"/rfps/[rfp_id]/plan">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();
  const { milestones, tasks } = planFor(db, rfp_id);
  const tasksDone = tasks.filter((t) => t.status === "complete").length;
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  const tier = rfp.support_tier ?? tierHistory(db, rfp_id)[0]?.assigned_tier ?? null;
  // The header's reading of the deadline, offset included, so the two never disagree.
  const deadlineSource = rfpFrame(db, rfp_id)?.deadlineSource ?? null;
  const deadlineMs = rfp.submission_deadline ? Date.parse(rfp.submission_deadline) : null;
  const canApprove = rfp.lifecycle_state === "tier_assigned";
  const tierReady = rfp.lifecycle_state === "pursue_approved";
  const approved = APPROVED_STATES.includes(rfp.lifecycle_state);
  const kickoff = kickoffAnswers(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name }).from(people).orderBy(people.name).all();
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));
  const owners = [{ id: DEMO_ACTOR_ID, name: `${actorName(DEMO_ACTOR_ID)} (you)` }, ...roster];
  // Found in the package but not yet on the RFP: read as a suggestion, not as fact.
  const methodFound = rfp.submission_method.length ? null : foundField(db, rfp_id, "submission_method");
  const questionsFound = rfp.questions_deadline ? null : foundField(db, rfp_id, "questions_deadline");
  const questionsFoundAt = questionsFound ? isoOrNull(questionsFound, rfp.submission_timezone) : null;

  const load = rfpAssignments(db, rfp_id);
  const names = new Map([[DEMO_ACTOR_ID, actorName(DEMO_ACTOR_ID)], ...rosterNames]);

  return (
    <PageFrame>
      <WhoIsOnIt
        rfpId={rfp_id}
        ownerId={rfp.opportunity_owner_id}
        leadId={rfp.rfp_lead_id}
        names={names}
        load={load}
      />

      <SectionHeading
        title={<span className="whitespace-nowrap">Project plan</span>}
        meta={
          milestones.length
            ? `${milestones.length} milestones · ${tasks.length} tasks, back-planned from the deadline`
            : tier
              ? "Every milestone lands at or before the submission deadline"
              : tierReady
                ? "Back-planned from the deadline once the support tier is assigned"
                : "Back-planned from the deadline once the RFP is pursued and a support tier is assigned"
        }
        actions={
          // Audit RF-14 (P2): with no tier there is nothing to back-plan, so the primary is the way to one.
          !tier && !milestones.length ? (
            <Link href={`/rfps/${rfp_id}/decision#${tierReady ? "tier-h" : "pursue-h"}`} className={buttonVariants({ variant: "default" })}>
              {tierReady ? "Assign the support tier" : "Record pursue decision"}
            </Link>
          ) : (
          <ActionButton
            rfpId={rfp_id}
            run={runPlanGeneration}
            what="plan"
            label={milestones.length ? "Generate the plan again" : "Generate the project plan"}
            busyLabel="Back-planning from the deadline"
            running={isJobLive(latestStepJob(db, rfp_id, "plan"))}
            variant={milestones.length ? "outline" : "default"}
            hint={milestones.length ? "Replaces this plan" : undefined}
          />
          )
        }
      />

      <dl className="grid gap-x-8 gap-y-3 text-table @min-[720px]:grid-cols-4 @min-[480px]:grid-cols-2">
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
            {tier ? <Tag>{label(tier)}</Tag> : <span className="text-muted-foreground">· no tier</span>}
          </dd>
          {tier && <dd className="text-meta text-muted-foreground">{TIER_DELIVERABLES[tier].length} deliverables at this tier</dd>}
        </div>
      </dl>

      {milestones.length === 0 ? (
        <EmptyState variant="panel" title="No plan yet" body="Generate one after the tier is assigned. The submission milestone is the deadline itself." />
      ) : (
        <>
          <section aria-labelledby="kickoff-h" className="flex flex-col gap-3">
            <SectionHeading id="kickoff-h" title="Kick-off questions" />
            <KickoffAnswers
              rfpId={rfp_id}
              actorName={actorName(DEMO_ACTOR_ID)}
              questions={KICKOFF_QUESTIONS}
              recorded={
                kickoff
                  ? {
                      answers: kickoff.answers,
                      line: `${answeredCount(kickoff.answers)} of ${KICKOFF_QUESTIONS.length} answered. Recorded by ${actorName(kickoff.recorded_by, rosterNames)}, ${monthDay(kickoff.recorded_at)}.`,
                    }
                  : null
              }
              suggestions={kickoff ? [] : kickoffPrefill(db, rfp_id)}
              submit={submitKickoffAnswers}
            />
          </section>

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
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.map((t) => (
                  <TableRow key={t.task_id}>
                    <TableCell className="max-w-[10rem] truncate font-semibold @2xl:max-w-[360px]" title={t.title}>
                      {t.title}
                    </TableCell>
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
                    <TableCell className="whitespace-nowrap">{plannedDay(t.due_at)}</TableCell>
                    <TableCell hide="4xl" numeric className="whitespace-nowrap">
                      {t.effort_hours_low === null || t.effort_hours_high === null ? <span className="text-tertiary">Not estimated</span> : `${t.effort_hours_low} to ${t.effort_hours_high} h`}
                    </TableCell>
                    <TableCell className="py-0 whitespace-nowrap">
                      <TaskStatusSelect taskId={t.task_id} title={t.title} status={t.status} setStatus={submitTaskStatus.bind(null, rfp_id)} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section aria-labelledby="forms-h" className="flex max-w-measure flex-col gap-3">
            <SectionHeading id="forms-h" title="Required forms" meta={artifacts.length || undefined} />
            {artifacts.length === 0 ? (
              <p className="text-table text-pretty text-muted-foreground">Extraction found no named forms. The kick-off call is where signature, copy count and seal requirements get written down.</p>
            ) : (
              <ul className="flex flex-col text-table">
                {artifacts.map((a) => (
                  <li key={a.required_artifact_id} className="flex items-center justify-between gap-3 border-b border-border py-1.5 last:border-0">
                    <span className="min-w-0 truncate">{a.name}</span>
                    <StatePill done={a.provided}>{a.provided ? "In the package" : "Not provided"}</StatePill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="timeline-h" className="flex max-w-measure flex-col gap-3">
            <SectionHeading id="timeline-h" title="Timeline" />
            <ol className="flex flex-col text-table">
              {milestones.map((m) => {
                const late = deadlineMs !== null && Date.parse(m.planned_at) > deadlineMs;
                return (
                  <li key={m.milestone_id} className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-3 border-b border-border py-1.5 last:border-0", m.source_deadline && "font-semibold")}>
                    <span className="tabular-nums text-muted-foreground">{plannedDay(m.planned_at)}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {m.source_deadline && <Flag aria-hidden className="size-3.5 shrink-0" />}
                      {m.title}
                      {m.source_deadline && <span className="text-meta">Deadline</span>}
                      {m.owner_role && <span className="text-meta font-normal text-muted-foreground">{roleLabel(m.owner_role)}</span>}
                      {late && (
                        <span className="inline-flex items-center gap-1 text-meta font-normal text-muted-foreground">
                          <TriangleAlert aria-hidden className="size-3" />
                          Past the deadline
                        </span>
                      )}
                      {m.status !== "not_started" && <StatePill state={m.status} />}
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>

          <section aria-labelledby="approve-h" className="flex max-w-measure flex-col gap-3 border-t border-border pt-5">
            <SectionHeading id="approve-h" title="Approve the plan" />
            {canApprove ? (
              <ApprovePlanForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} actorName={actorName(DEMO_ACTOR_ID)} held={!!kickoff} submit={submitPlanApproval} />
            ) : (
              <p className="text-table text-muted-foreground">
                {approved ? "Approved." : "The plan can be approved once a support tier is assigned."}
              </p>
            )}
          </section>
        </>
      )}
    </PageFrame>
  );
}
