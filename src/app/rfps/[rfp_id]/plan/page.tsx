import { eq } from "drizzle-orm";
import { Flag, TriangleAlert } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { ApprovePlanForm } from "@/components/decide/approve-plan-form";
import { KickoffAnswers } from "@/components/decide/kickoff-answers";
import { TaskOwnerSelect } from "@/components/decide/task-owner-select";
import { roleLabel } from "@/components/decide/roles";
import { formatDeadlineTime, dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { getDb } from "@/lib/domain/db";
import { KICKOFF_QUESTIONS, planFor } from "@/lib/decide/plan";
import { answeredCount, foundField, kickoffAnswers, kickoffPrefill } from "@/lib/decide/kickoff";
import { TIER_DELIVERABLES, tierHistory } from "@/lib/decide/tier";
import { people, required_artifacts, rfp_opportunities } from "@/lib/domain/schema";
import { rfpFrame } from "@/lib/rfp/frame";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { instantOrNull } from "@/lib/time/zone";
import { cn } from "@/lib/utils";
import { runPlanGeneration, submitKickoffAnswers, submitPlanApproval, submitTaskOwner } from "./actions";

export const metadata = { title: "Plan · TSI RFX" };
export const dynamic = "force-dynamic";

const TH = "sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-left text-xs font-normal whitespace-nowrap text-muted-foreground";
const TD = "h-(--row-h) border-b border-border px-(--cell-px) whitespace-nowrap";
const H2 = "text-[13px] font-semibold";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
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
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  const tier = rfp.support_tier ?? tierHistory(db, rfp_id)[0]?.assigned_tier ?? null;
  // The header's reading of the deadline, offset included, so the two never disagree.
  const deadlineSource = rfpFrame(db, rfp_id)?.deadlineSource ?? null;
  const deadlineMs = rfp.submission_deadline ? Date.parse(rfp.submission_deadline) : null;
  const canApprove = rfp.lifecycle_state === "tier_assigned";
  const approved = APPROVED_STATES.includes(rfp.lifecycle_state);
  const kickoff = kickoffAnswers(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name }).from(people).orderBy(people.name).all();
  const rosterNames = new Map(roster.map((p) => [p.id, p.name] as const));
  const owners = [{ id: DEMO_ACTOR_ID, name: `${actorName(DEMO_ACTOR_ID)} (you)` }, ...roster];
  // Found in the package but not yet on the RFP: read as a suggestion, not as fact.
  const methodFound = rfp.submission_method.length ? null : foundField(db, rfp_id, "submission_method");
  const questionsFound = rfp.questions_deadline ? null : foundField(db, rfp_id, "questions_deadline");
  const questionsFoundAt = questionsFound ? instantOrNull(questionsFound, rfp.submission_timezone) : null;

  return (
    <div className="@container flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-[13px] text-muted-foreground">
          {milestones.length
            ? `${milestones.length} milestones and ${tasks.length} tasks, back-planned from the deadline. A new run replaces this plan.`
            : tier
              ? "Every milestone lands at or before the submission deadline."
              : "The plan is generated after a support tier is assigned."}
        </p>
        <div className="ml-auto">
          <ActionButton
            rfpId={rfp_id}
            run={runPlanGeneration}
            what="plan"
            label={milestones.length ? "Generate the plan again" : "Generate the project plan"}
            busyLabel="Back-planning from the deadline"
            running={isJobLive(latestStepJob(db, rfp_id, "plan"))}
            variant={milestones.length ? "outline" : "default"}
          />
        </div>
      </div>

      <dl className="grid gap-x-8 gap-y-3 text-[13px] @min-[720px]:grid-cols-4 @min-[480px]:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Client</dt>
          <dd className="font-medium">{rfp.issuer_name}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Due date</dt>
          <dd className="font-medium tabular-nums">{formatDeadlineTime(rfp.submission_deadline, rfp.submission_timezone, deadlineSource)}</dd>
          <dd className="text-xs text-muted-foreground">{dueInLabel(rfp.submission_deadline, undefined, rfp.submission_timezone)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Clarifying question deadline</dt>
          <dd className={cn("font-medium", !rfp.questions_deadline && !questionsFound && "font-normal text-muted-foreground")}>
            {rfp.questions_deadline
              ? formatDeadlineTime(rfp.questions_deadline, rfp.submission_timezone)
              : questionsFound
                ? questionsFoundAt
                  ? formatDeadlineTime(questionsFoundAt, rfp.submission_timezone)
                  : questionsFound
                : "Not in the package"}
          </dd>
          {questionsFound && <dd className="text-xs text-muted-foreground">Found in the package, not yet confirmed</dd>}
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Submission method and tier</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            <span className={cn(!rfp.submission_method.length && !methodFound && "text-muted-foreground", methodFound && "underline decoration-dotted underline-offset-2")} title={methodFound ? "Found in the package, not yet confirmed" : undefined}>
              {rfp.submission_method.length ? rfp.submission_method.map((m) => label(m)).join(", ") : (methodFound ?? "Not in the package")}
            </span>
            {tier ? <Tag>{label(tier)}</Tag> : <span className="text-muted-foreground">· no tier</span>}
          </dd>
          {tier && <dd className="text-xs text-muted-foreground">{TIER_DELIVERABLES[tier].length} deliverables at this tier</dd>}
        </div>
      </dl>

      {milestones.length === 0 ? (
        <p className="rounded-md border border-border bg-surface px-4 py-8 text-[13px] text-muted-foreground">
          No plan yet. Generate one after the tier is assigned. The submission milestone is the deadline itself.
        </p>
      ) : (
        <>
          <section aria-labelledby="kickoff-h" className="flex flex-col gap-2">
            <h2 id="kickoff-h" className={H2}>
              Kick-off questions
            </h2>
            <KickoffAnswers
              rfpId={rfp_id}
              actorName={actorName(DEMO_ACTOR_ID)}
              questions={KICKOFF_QUESTIONS}
              recorded={
                kickoff
                  ? {
                      answers: kickoff.answers,
                      line: `${answeredCount(kickoff.answers)} of ${KICKOFF_QUESTIONS.length} answered. Recorded by ${actorName(kickoff.recorded_by, rosterNames)}, ${day(kickoff.recorded_at)}.`,
                    }
                  : null
              }
              suggestions={kickoff ? [] : kickoffPrefill(db, rfp_id)}
              submit={submitKickoffAnswers}
            />
          </section>

          <section aria-labelledby="tasks-h" className="flex flex-col gap-2">
            <h2 id="tasks-h" className={H2}>
              Proposal gaps and assignments <span className="font-normal text-tertiary tabular-nums">{tasks.length}</span>
            </h2>
            <div className="overflow-x-auto rounded-md border border-border bg-surface">
              <table className="w-full min-w-[860px] border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Tasks with owner, dates, effort range and status">
                <thead>
                  <tr>
                    {["Task", "Type", "Owner", "Starts", "Due", "Effort", "Status"].map((h) => (
                      <th key={h} scope="col" className={cn(TH, h === "Effort" && "text-right")}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => (
                    <tr key={t.task_id} className="hover:bg-surface-hover">
                      <td className={cn(TD, "max-w-[360px] truncate font-medium")} title={t.title}>
                        {t.title}
                      </td>
                      <td className={TD}>{label(t.task_type)}</td>
                      <td className={cn(TD, "py-0")}>
                        <TaskOwnerSelect
                          taskId={t.task_id}
                          title={t.title}
                          ownerId={t.owner_id}
                          roleText={roleLabel(t.owner_role)}
                          people={owners}
                          assign={submitTaskOwner.bind(null, rfp_id)}
                        />
                      </td>
                      <td className={cn(TD, "tabular-nums")}>{day(t.start_at)}</td>
                      <td className={cn(TD, "tabular-nums")}>{day(t.due_at)}</td>
                      <td className={cn(TD, "text-right tabular-nums")}>
                        {t.effort_hours_low === null || t.effort_hours_high === null ? <span className="text-tertiary">Not estimated</span> : `${t.effort_hours_low} to ${t.effort_hours_high} h`}
                      </td>
                      <td className={TD}>
                        <StatePill state={t.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="forms-h" className="flex max-w-[68ch] flex-col gap-2">
            <h2 id="forms-h" className={H2}>
              Required forms
            </h2>
            {artifacts.length === 0 ? (
              <p className="text-[13px] text-pretty text-muted-foreground">Extraction found no named forms. The kick-off call is where signature, copy count and seal requirements get written down.</p>
            ) : (
              <ul className="flex flex-col text-[13px]">
                {artifacts.map((a) => (
                  <li key={a.required_artifact_id} className="flex items-center justify-between gap-3 border-b border-border py-1.5 last:border-0">
                    <span className="min-w-0 truncate">{a.name}</span>
                    <StatePill done={a.provided}>{a.provided ? "In the package" : "Not provided"}</StatePill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="timeline-h" className="flex max-w-[68ch] flex-col gap-2">
            <h2 id="timeline-h" className={H2}>
              Timeline
            </h2>
            <ol className="flex flex-col text-[13px]">
              {milestones.map((m) => {
                const late = deadlineMs !== null && Date.parse(m.planned_at) > deadlineMs;
                return (
                  <li key={m.milestone_id} className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] items-baseline gap-3 border-b border-border py-1.5 last:border-0", m.source_deadline && "font-semibold")}>
                    <span className="tabular-nums text-muted-foreground">{day(m.planned_at)}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {m.source_deadline && <Flag aria-hidden className="size-3.5 shrink-0" />}
                      {m.title}
                      {m.source_deadline && <span className="text-xs font-medium">Deadline</span>}
                      {m.owner_role && <span className="text-xs font-normal text-muted-foreground">{roleLabel(m.owner_role)}</span>}
                      {late && (
                        <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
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

          <section aria-labelledby="approve-h" className="flex max-w-[68ch] flex-col gap-3 border-t border-border pt-5">
            <h2 id="approve-h" className={H2}>
              Approve the plan
            </h2>
            {canApprove ? (
              <ApprovePlanForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} actorName={actorName(DEMO_ACTOR_ID)} held={!!kickoff} submit={submitPlanApproval} />
            ) : (
              <p className="text-[13px] text-muted-foreground">
                {approved ? `Approved. This RFP reads ${label(rfp.lifecycle_state).toLowerCase()}.` : `The plan is approved once a tier is assigned. This RFP reads ${label(rfp.lifecycle_state).toLowerCase()}.`}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
