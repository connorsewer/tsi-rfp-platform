import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { GovernanceChip, PendingApprovalChip, StateChip } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { formatDeadline, dueInLabel } from "@/components/rfp/dates";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { ActionButton } from "@/components/decide/action-button";
import { ApprovePlanForm } from "@/components/decide/approve-plan-form";
import { roleLabel } from "@/components/decide/roles";
import { getDb } from "@/lib/domain/db";
import { required_artifacts, rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { KICKOFF_QUESTIONS, REQUIRED_APPROVALS, planFor } from "@/lib/decide/plan";
import { tierHistory, TIER_DELIVERABLES } from "@/lib/decide/tier";
import { runPlanGeneration, submitPlanApproval } from "./actions";

export const metadata = { title: "Plan · TSI RFX platform" };
export const dynamic = "force-dynamic";

/**
 * Sections follow `Project Plan for Kick-off Call.dotx`: the header block, the
 * kick-off questions, gaps and assignments, required forms, required approvals,
 * then the timeline. Nikki reads the screen the way she reads the document.
 */
const LABEL = "text-xs font-semibold uppercase text-muted-foreground";
const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function PlanPage({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = await db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();
  const { milestones, tasks } = planFor(db, rfp_id);
  const artifacts = await db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  const tier = rfp.support_tier ?? tierHistory(db, rfp_id)[0]?.assigned_tier ?? null;

  const deadline = rfp.submission_deadline;
  const deadlineMs = deadline ? new Date(deadline).getTime() : null;
  const submission = milestones.find((m) => m.source_deadline);
  const canApprove = rfp.lifecycle_state === "tier_assigned";
  const approved = ["planning", "drafting", "owner_review", "domain_review", "final_qa", "submission_ready", "submitted", "awaiting_outcome"].includes(rfp.lifecycle_state);

  return (
    <>
      <PageHeader
        title="Plan"
        lede="Back-planned from the submission deadline, in the order the kick-off document asks for it. Effort is a range, because an estimate that hides its uncertainty is not an estimate."
        actions={
          <ActionButton
            rfpId={rfp_id}
            run={runPlanGeneration}
            label={milestones.length ? "Generate the plan again" : "Generate the project plan"}
            busyLabel="Back-planning…"
            variant={milestones.length ? "outline" : "default"}
            hint={milestones.length ? "A new run replaces this plan." : tier ? undefined : "Assign a support tier first."}
          />
        }
      />

      {/* 1. The template's header block. */}
      <Panel className="mb-5 p-6">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className={LABEL}>Client</dt>
            <dd className="mt-1 text-[15px] font-semibold">{rfp.issuer_name}</dd>
          </div>
          <div>
            <dt className={LABEL}>Due date</dt>
            <dd className="mt-1 text-[15px] font-semibold">{formatDeadline(deadline, rfp.submission_timezone)}</dd>
            <dd className="text-sm text-muted-foreground">{dueInLabel(deadline)}</dd>
          </div>
          <div>
            <dt className={LABEL}>Clarifying question deadline</dt>
            <dd className="mt-1 text-[15px] font-semibold">{rfp.questions_deadline ? formatDeadline(rfp.questions_deadline, rfp.submission_timezone) : "Not extracted"}</dd>
          </div>
          <div>
            <dt className={LABEL}>Submission requirements</dt>
            <dd className="mt-1 text-[15px] font-semibold">
              {rfp.submission_method.length ? rfp.submission_method.map((m) => label(m)).join(", ") : "Not extracted"}
            </dd>
          </div>
        </dl>
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-4 text-sm">
          <StateChip state={rfp.lifecycle_state} />
          {tier ? (
            <span className="text-muted-foreground">
              Running at <span className="font-semibold text-foreground">{label(tier)}</span>: {TIER_DELIVERABLES[tier].length} deliverables
            </span>
          ) : (
            <span className="text-muted-foreground">No support tier assigned yet.</span>
          )}
          <PendingApprovalChip />
          <span className="text-xs text-muted-foreground">Service package proposed-1.0.0</span>
        </div>
      </Panel>

      {milestones.length === 0 ? (
        <Panel>
          <EmptyState
            title="No plan yet"
            body="Generate one after the tier is assigned. Every milestone lands at or before the submission deadline, and the submission milestone is the deadline itself."
          />
        </Panel>
      ) : (
        <div className="grid gap-5">
          {/* 2. Kick-off questions, from the template. */}
          <Panel className="p-6">
            <h2 className="text-base font-semibold">Kick-off questions</h2>
            <p className="mt-1 mb-4 max-w-2xl text-pretty text-sm text-muted-foreground">
              The kick-off document&apos;s questions, in its order. Answers are captured on the call, not generated here.
            </p>
            <ol className="grid gap-2 md:grid-cols-2">
              {KICKOFF_QUESTIONS.map((question, i) => (
                <li key={question} className="flex gap-3 text-pretty text-[15px]">
                  <span className="shrink-0 tabular-nums text-muted-foreground">{i + 1}.</span>
                  {question}
                </li>
              ))}
            </ol>
          </Panel>

          {/* 3. Gaps and assignments: the task table. */}
          <Panel className="overflow-x-auto" scrollLabel="Tasks and assignments">
            <div className="flex flex-wrap items-end justify-between gap-3 px-6 pt-6 pb-4">
              <div>
                <h2 className="text-base font-semibold">Proposal gaps and assignments</h2>
                <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                  Everything outstanding before submission, by owner role and due date. Effort is a low–high range.
                </p>
              </div>
              <p className="text-sm text-muted-foreground tabular-nums">{tasks.length} tasks</p>
            </div>
            <table className="w-full min-w-[960px] border-collapse">
              <caption className="sr-only">Tasks with owner role, dates, effort range and status</caption>
              <thead>
                <tr className="border-y border-border">
                  <th scope="col" className={TH}>Task</th>
                  <th scope="col" className={TH}>Type</th>
                  <th scope="col" className={TH}>Owner role</th>
                  <th scope="col" className={TH}>Starts</th>
                  <th scope="col" className={TH}>Due</th>
                  <th scope="col" className={TH}>Effort</th>
                  <th scope="col" className={TH}>Status</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.task_id} className="border-b border-border last:border-0">
                    <td className={`${TD} font-medium`}>{task.title}</td>
                    <td className={TD}>{label(task.task_type)}</td>
                    <td className={TD}>{roleLabel(task.owner_role)}</td>
                    <td className={`${TD} tabular-nums whitespace-nowrap`}>{task.start_at.slice(0, 10)}</td>
                    <td className={`${TD} tabular-nums whitespace-nowrap`}>{task.due_at.slice(0, 10)}</td>
                    <td className={`${TD} tabular-nums whitespace-nowrap`}>
                      {task.effort_hours_low === null || task.effort_hours_high === null
                        ? <span className="text-muted-foreground">Not estimated</span>
                        : `${task.effort_hours_low}–${task.effort_hours_high} h`}
                    </td>
                    <td className={TD}>{label(task.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          {/* 4. Required forms. */}
          <div className="grid gap-5 lg:grid-cols-2">
            <Panel className="p-6">
              <h2 className="text-base font-semibold">Required forms</h2>
              {artifacts.length === 0 ? (
                <p className="mt-2 text-pretty text-sm text-muted-foreground">
                  Extraction found no named forms in this package. The kick-off call is where signature, copy count and seal
                  requirements get written down.
                </p>
              ) : (
                <ul className="mt-4 grid gap-2">
                  {artifacts.map((artifact) => (
                    <li key={artifact.required_artifact_id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2 last:border-0">
                      <span className="text-[15px]">{artifact.name}</span>
                      <GovernanceChip verdict={artifact.provided ? "green" : "amber"}>
                        {artifact.provided ? "In the package" : "Not provided"}
                      </GovernanceChip>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            {/* 5. Required approvals. */}
            <Panel className="p-6">
              <h2 className="text-base font-semibold">Required approvals</h2>
              <p className="mt-1 mb-4 text-pretty text-sm text-muted-foreground">
                The template&apos;s three approval lanes. Each stays a person&apos;s sign-off; nothing here approves anything.
              </p>
              <ul className="grid gap-2">
                {REQUIRED_APPROVALS.map((role) => (
                  <li key={role} className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2 last:border-0">
                    <span className="text-[15px]">{role}</span>
                    <GovernanceChip verdict="amber" explain="No approval has been recorded against this lane.">
                      Not recorded
                    </GovernanceChip>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>

          {/* 6. Timeline. */}
          <Panel className="p-6">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Timeline</h2>
                <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                  Anchored on the deadline. Nothing is scheduled past it; a date that came back later was pulled back and the
                  pull-back was recorded.
                </p>
              </div>
              {submission && (
                <p className="text-sm text-muted-foreground">
                  Deadline anchor: <span className="font-semibold tabular-nums text-foreground">{submission.planned_at.slice(0, 10)}</span>
                </p>
              )}
            </div>
            <ol className="grid gap-0">
              {milestones.map((milestone) => {
                const late = deadlineMs !== null && new Date(milestone.planned_at).getTime() > deadlineMs;
                return (
                  <li key={milestone.milestone_id} className="grid grid-cols-[6.5rem_1fr] items-start gap-4 border-b border-border py-3 last:border-0">
                    <span className="tabular-nums text-sm text-muted-foreground">{milestone.planned_at.slice(0, 10)}</span>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className={`text-[15px] ${milestone.source_deadline ? "font-semibold" : ""}`}>{milestone.title}</span>
                      <span className="text-sm text-muted-foreground">{roleLabel(milestone.owner_role)}</span>
                      {milestone.source_deadline && (
                        <GovernanceChip verdict="blocked" explain="This date is the solicitation's own deadline. Nothing moves it.">
                          The deadline
                        </GovernanceChip>
                      )}
                      {late && <GovernanceChip verdict="red">Past the deadline</GovernanceChip>}
                      {milestone.status !== "not_started" && <span className="text-sm">{label(milestone.status)}</span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Panel>

          <Panel className="p-6">
            <h2 className="text-base font-semibold">Approve the plan</h2>
            <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
              Approval is what starts drafting. The live kick-off is waived for the demo, and the waiver is written down with its
              reason rather than assumed.
            </p>
            {canApprove ? (
              <ApprovePlanForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} submit={submitPlanApproval} />
            ) : (
              <p className="text-pretty text-sm text-muted-foreground">
                {approved
                  ? `Already approved. This RFP reads ${label(rfp.lifecycle_state).toLowerCase()}.`
                  : `The plan is approved once a tier is assigned. This RFP reads ${label(rfp.lifecycle_state).toLowerCase()}.`}
              </p>
            )}
          </Panel>
        </div>
      )}
    </>
  );
}
