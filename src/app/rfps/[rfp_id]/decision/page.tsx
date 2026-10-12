import { ClockAlert } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { DecideKeys } from "@/components/decide/decide-keys";
import { DecisionForm } from "@/components/decide/decision-form";
import { ReviseDecision } from "@/components/decide/revise-decision";
import { PreDecisionForm } from "@/components/decide/predecision-form";
import { Lines, Plain, Quiet, Section } from "@/components/decide/section";
import { TrackRecordList } from "@/components/decide/track-record";
import { WeightSliders } from "@/components/decide/weight-sliders";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Meter } from "@/components/tsi/meter";
import { PageFrame, SectionHeading } from "@/components/tsi/page-header";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { WhoCan } from "@/components/shell/who-can";
import { cn } from "@/lib/utils";
import { policy } from "@/config/policy";
import { getDb } from "@/lib/domain/db";
import { canPassWithoutPackage, canRevise, NEXT_ACTION } from "@/lib/decide/decision";
import { decisionView, factorLines, slaConsequence } from "@/lib/decide/decision-view";
import type { DimensionName } from "@/lib/decide/rank";
import { TIER_DELIVERABLES } from "@/lib/decide/tier";
import { planFor } from "@/lib/decide/plan";
import { buttonVariants } from "@/components/ui/button";
import { ContractTermsList } from "@/components/decide/contract-terms";
import { decisionRecord } from "@/lib/decide/decision-record";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { monthDay } from "@/lib/format/date";
import { actorName } from "@/lib/shell/people";
import { triageAttested } from "@/lib/ingest/stage-checks";
import { addPackageNote, runDecisionPackage, runTierRecommendation, reviseBidDecision, submitBidDecision, submitPreDecisionAuthorization } from "./actions";
import { AddPackageNote } from "@/components/decide/add-package-note";
import { TeamNoteList } from "@/components/decide/team-notes";
import { notesAfter, TEAM_NOTE_MAX, teamNotes } from "@/lib/decide/team-notes";
import { teamNoteWords } from "@/lib/go-no-go/words";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesRfpEdits } from "@/lib/shell/who-can";

export const metadata = { title: "Decision · TSI RFX" };
export const dynamic = "force-dynamic";

const lower = (v: string | null | undefined) => label(v).toLowerCase();
const EVENT_WORDS: Record<string, string> = {
  "decision_package.generated": "Decision package generated",
  "predecision_work.authorized": "Pre-decision work authorized",
  "bid_decision.recorded": "Pursue decision recorded",
  "support_tier.assigned": "Support tier assigned",
  "support_tier.overridden": "Support tier assigned over the suggestion",
};
const TASK_WORDS: Record<string, string> = { "AI-TASK-006": "Decision package", "AI-TASK-007": "Tier recommendation" };

interface Summary {
  classification?: string;
  level?: string;
  blockers?: unknown;
  conditions?: unknown;
  positive_factors?: unknown;
  concerns?: unknown;
  factors?: unknown;
  risks?: unknown;
  days_remaining?: number | null;
}

/**
 * docs/ui/pages/decide.md Decision (WO-UI-24). The package in the order a decision is made,
 * as one numbered reading column; beside it a rail with the suggestion, the verdict and the
 * act that is open now (design plan: the act never sits below the reading).
 */
export default async function DecisionPage({ params }: PageProps<"/rfps/[rfp_id]/decision">) {
  const zone = await showViewerTimes();
  const signed = await me();
  // Design C1: a viewer sees the record, not the acts; one line says who can.
  const { rfp_id } = await params;
  const db = getDb();
  const canWrite = await seesRfpEdits(db, rfp_id);
  const v = decisionView(db, rfp_id);
  if (!v) notFound();
  const { record, lessons, themesByBid, terms, last } = await decisionRecord(db, rfp_id);
  const lob = label(v.rfp.line_of_business);
  const { rfp, pkg, decisions, auth, tiers, tierRec, runs, events, gateCount } = v;
  const roster = new Map(v.roster.map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const notes = teamNotes(db, rfp_id);
  const closed = rfp.lifecycle_state.endsWith("_closed");

  /**
   * D-194 "From the team" (design audit C1, C2, C9): above the package, the team's notes in their own
   * words, and the one link that adds one. Not drawn when there is nothing to show and nothing to add.
   */
  const fromTheTeam = (after: string | null) => {
    const canAdd = canWrite && !closed;
    if (!notes.length && !canAdd) return null;
    const late = after ? notesAfter(notes, after) : 0;
    return (
      <section aria-labelledby="team-h" className="flex flex-col gap-3">
        <h2 id="team-h" className="text-title-sm font-semibold">
          From the team
        </h2>
        <TeamNoteList notes={notes.map((n) => teamNoteWords(n, who, zone))} />
        {late > 0 && (
          <Quiet>
            {late === notes.length ? (late === 1 ? "This note came" : "These notes came") : `${late} of these notes came`} after this version of the package. Generate a new version for the package to weigh {late === 1 ? "it" : "them"}.
          </Quiet>
        )}
        {canAdd && <AddPackageNote rfpId={rfp_id} actorName={signed.name} max={TEAM_NOTE_MAX} add={addPackageNote} />}
      </section>
    );
  };

  const canDecide = rfp.lifecycle_state === "decision_pending" || rfp.lifecycle_state === "work_started_decision_pending";
  const canAuthorize = rfp.lifecycle_state === "decision_pending";
  const canAssignTier = rfp.lifecycle_state === "pursue_approved" || rfp.lifecycle_state === "tier_assigned";
  const pkgRun = runs.find((r) => r.id === pkg?.ai_run_id);

  const running = isJobLive(latestStepJob(db, rfp_id, "decision_package"));
  const generate = (
    <ActionButton
      rfpId={rfp_id}
      run={runDecisionPackage}
      what="package"
      label={pkg ? "Generate a new version" : "Generate the decision package"}
      busyLabel="Writing the decision package"
      variant={pkg ? "outline" : "default"}
      running={running}
    />
  );

  if (!pkg) {
    // A5-07: passing on a bid doesn't wait on a package. A no-pursue recorded without one shows here as the decision.
    const passed = decisions[0] ?? null;
    const canPass = !passed && canPassWithoutPackage(rfp.lifecycle_state) && canWrite;
    return (
      <PageFrame width="split">
        {passed ? (
          <section aria-labelledby="verdict-h" className="flex flex-col gap-1.5">
            <h2 id="verdict-h" className="text-title-sm font-semibold">{label(passed.decision)}</h2>
            <p className="text-meta text-muted-foreground">
              {who(passed.decision_owner_id)} · {formatDateTime(passed.decided_at)} · recorded without a decision package
            </p>
            <p className="text-table text-pretty">{passed.rationale}</p>
            <p className="text-table">
              <TextLink href={`/rfps/${rfp_id}/decision/summary`}>Go/no-go summary</TextLink>
            </p>
          </section>
        ) : (
          <EmptyState
            variant="panel"
            title="No decision package yet"
            body="The package reads the extraction: gates, attractiveness, feasibility, risk and the tier. Generate it once extraction has run. Passing on the bid doesn't need one."
            action={canWrite ? generate : <WhoCan action="app/rfps/[rfp_id]/decision/actions.ts runDecisionPackage" act="generate the package" />}
          />
        )}
        {fromTheTeam(null)}
        {canPass && (
          <details className="group/pass border-t border-border pt-5">
            <summary className="w-fit cursor-pointer rounded-xs text-table font-semibold outline-none select-none focus-visible:focus-ring">Record no pursue now</summary>
            <div className="mt-3">
              <DecisionForm
                rfpId={rfp_id}
                actorId={signed.actorId}
                systemRecommendation={null}
                decisionPackageId={null}
                decisions={["no_pursue"]}
                executives={v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }))}
                nextActions={NEXT_ACTION}
                submit={submitBidDecision}
              />
            </div>
          </details>
        )}
        <section aria-labelledby="track-record-h" className="flex flex-col gap-3">
          <SectionHeading id="track-record-h" title="Similar past bids" />
          <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} lossThemes={themesByBid} lastBid={last} />
        </section>
      </PageFrame>
    );
  }

  const gate = (pkg.gate_summary ?? {}) as Summary;
  const attr = (pkg.attractiveness_summary ?? {}) as Summary;
  const feas = (pkg.delivery_feasibility_summary ?? {}) as Summary;
  const risk = (pkg.risk_summary ?? {}) as Summary;
  const scores = pkg.dimension_scores as Partial<Record<DimensionName, number>>;
  const final = decisions[0] ?? null;
  // Audit RF-02: the rail, section 2 and section 10 read one clock. The recorded event is what the
  // audit trail and Activity show, so each decision's time comes from it (newest first, like decisions).
  const decisionEvents = events.filter((e) => e.event_type === "bid_decision.recorded");
  const decidedAt = (i: number) => (decisionEvents.length === decisions.length ? decisionEvents[i]!.event_at : decisions[i]!.decided_at);
  const runEv = pkgRun ? `run:${pkgRun.id}` : undefined;
  const firstCite = (...groups: ReturnType<typeof factorLines>[]) => groups.flat().find((l) => l.cites.length)?.cites[0]?.ev ?? runEv;

  const gateLines = [...factorLines("Candidate blocker", gate.blockers), ...factorLines("Condition", gate.conditions)];
  const attrLines = [...factorLines("Factor", attr.positive_factors), ...factorLines("Concern", attr.concerns)];
  const feasLines = factorLines("Factor", feas.factors);
  const riskLines = factorLines("Risk", risk.risks);
  const sla = policy.decision.decision_sla_hours;
  const tierSuggested = tierRec?.recommendation.recommended_tier ?? pkg.recommended_support_tier;
  const planDrafted = canAssignTier && planFor(db, rfp_id).milestones.length > 0;
  const planRunning = canAssignTier && isJobLive(latestStepJob(db, rfp_id, "plan"));
  const now = new Date();
  const overdue = !final && !!pkg.decision_due_at && Date.parse(pkg.decision_due_at) < now.getTime();

  /** The level in words, then the judge's score as a bar out of 5. "Unknown" beside a score contradicts the bar, so it shows only unscored (audit U3-22). */
  const reading = (level: string | undefined, d: DimensionName) => (
    <span className="inline-flex items-baseline gap-2">
      {level && !(level === "unknown" && typeof scores[d] === "number") && <span className="text-meta text-muted-foreground">{label(level)}</span>}
      {typeof scores[d] === "number" ? (
        <Meter value={scores[d]!} max={5} label="Fit score" valueText={`${scores[d]!.toFixed(2)} of 5`} barClassName="w-14 self-center" />
      ) : (
        <span className="text-meta text-tertiary">Not scored</span>
      )}
    </span>
  );

  const evidence = [
    { value: `package:${pkg.decision_package_id}:gates`, label: "Blockers and conditions" },
    { value: `package:${pkg.decision_package_id}:attractiveness`, label: "Attractiveness" },
    { value: `package:${pkg.decision_package_id}:feasibility`, label: "Feasibility" },
    { value: `package:${pkg.decision_package_id}:risk`, label: "Risk" },
    { value: `package:${pkg.decision_package_id}:tier`, label: "Support tier" },
    { value: `package:${pkg.decision_package_id}:missing`, label: "Missing information" },
  ];
  // D-091: a super admin revises the decision in force until the plan starts.
  const revisable = !!final && canRevise(rfp.lifecycle_state) && (await seesSuperAdminEdits());

  const rail = (
    <>
      <RailBlock id="rec-h" label="Suggested">
        <p className="text-title-sm font-semibold">{label(pkg.recommended_decision)}</p>
        <ConfidenceMeter value={pkg.recommendation_confidence} showName />
      </RailBlock>

      <RailBlock id="verdict-h" label="Decision">
        {final ? (
          <>
            <p className="text-title-sm font-semibold">{label(final.decision)}</p>
            <p className="text-meta text-muted-foreground">
              {who(final.decision_owner_id)} · {formatDateTime(decidedAt(0))}
              {final.override_flag && <> · over the suggestion of {lower(final.system_recommendation)}</>}
            </p>
            <p className="text-table text-pretty">{final.rationale}</p>
            {final.override_reason && final.override_reason !== final.rationale && <Quiet>Override reason: {final.override_reason}</Quiet>}
            {final.conditions.length > 0 && <Quiet>Conditions: {final.conditions.join("; ")}</Quiet>}
            {final.next_action && tiers.length === 0 && <Quiet>Next: {final.next_action}</Quiet>}
            {revisable && (
              <ReviseDecision
                rfpId={rfp_id}
                actorId={signed.actorId}
                systemRecommendation={pkg.recommended_decision}
                decisionPackageId={pkg.decision_package_id}
                executives={v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }))}
                evidence={evidence}
                nextActions={NEXT_ACTION}
                revise={reviseBidDecision}
              />
            )}
            {decisions.length > 1 && (
              <details className="text-table">
                <summary className="w-fit cursor-pointer rounded-xs text-meta text-muted-foreground outline-none focus-visible:focus-ring">Earlier decisions ({decisions.length - 1})</summary>
                <ul className="mt-1.5 flex flex-col gap-1 text-meta">
                  {decisions.slice(1).map((d, i) => (
                    <li key={d.bid_decision_id}>
                      <span className="font-semibold">{label(d.decision)}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {who(d.decision_owner_id)} · {formatDateTime(decidedAt(i + 1))}
                        {d.override_flag && " · override"}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <>
            <p className="text-title-sm font-semibold text-muted-foreground">Not recorded yet</p>
            {pkg.decision_due_at && (
              <p className={cn("flex items-center gap-1.5 text-table", overdue ? "font-semibold text-foreground" : "text-muted-foreground")}>
                {overdue && <ClockAlert aria-hidden className="size-3.5 shrink-0" />}
                {overdue ? "Was due" : "Decide by"} {formatDateTime(pkg.decision_due_at)}
              </p>
            )}
          </>
        )}
      </RailBlock>

      <RailBlock id="summary-h" label="For leadership">
        <p className="text-table text-pretty">
          <TextLink href={`/rfps/${rfp_id}/decision/summary`}>Go/no-go summary</TextLink>
        </p>
        <Quiet>One page for sales and executives, to read, print or share.</Quiet>
      </RailBlock>

      {canDecide && (
        <section aria-labelledby="pursue-h" className="flex flex-col gap-3 border-t border-border pt-5">
          <h2 id="pursue-h" className="text-title-sm font-semibold">
            Record pursue decision
          </h2>
          {!triageAttested(db, rfp_id) && (
            <Quiet>
              A pursue waits on the Triage checks. Confirm them on <TextLink inline href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>; a no-pursue doesn&rsquo;t.
            </Quiet>
          )}
          {canWrite ? (
            <DecisionForm
              rfpId={rfp_id}
              actorId={signed.actorId}
              systemRecommendation={pkg.recommended_decision}
              decisionPackageId={pkg.decision_package_id}
              executives={v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }))}
              evidence={evidence}
              nextActions={NEXT_ACTION}
              submit={submitBidDecision}
            />
          ) : (
            <WhoCan action="app/rfps/[rfp_id]/decision/actions.ts submitBidDecision" act="record the pursue decision" />
          )}
        </section>
      )}
      {!canDecide && !final && (
        <Quiet className="border-t border-border pt-5">
          {rfp.lifecycle_state.endsWith("_closed") ? "This RFP closed without a pursue decision." : "No pursue decision is open on this RFP yet."}
        </Quiet>
      )}

      {canAuthorize && canWrite && (
        <details className="group/pre border-t border-border pt-5">
          <summary className="w-fit cursor-pointer rounded-xs text-table font-medium outline-none select-none focus-visible:focus-ring">Or authorize work before the decision</summary>
          <div className="mt-3">
            <PreDecisionForm
              rfpId={rfp_id}
              actorId={signed.actorId}
              defaultCapHours={policy.decision.pre_decision_effort_cap_hours.value}
              capApprover={policy.decision.pre_decision_effort_cap_hours.status === "pending_approval" ? policy.decision.pre_decision_effort_cap_hours.approver : null}
              permitted={policy.decision.pre_decision_permitted_task_types.value}
              prohibited={policy.decision.pre_decision_prohibited_task_types.value}
              submit={submitPreDecisionAuthorization}
            />
          </div>
        </details>
      )}

      {canAssignTier && (
        <section aria-labelledby="tier-h" className="flex flex-col gap-3 border-t border-border pt-5">
          {/* AI plan 3.5: the tier is confirmed with the plan drafted for it, on Plan & assign. */}
          <h2 id="tier-h" className="text-title-sm font-semibold">
            Confirm tier and plan
          </h2>
          <p className="text-table text-pretty">
            Suggested: <span className="font-semibold">{label(tierSuggested)}</span>
            <span className="text-muted-foreground">
              {planDrafted ? ". The plan is drafted for it." : planRunning ? ". The plan is being drafted for it." : ". The plan isn't drafted yet."}
            </span>
          </p>
          {canWrite ? (
            <Link href={`/rfps/${rfp_id}/plan#confirm-h`} className={cn(buttonVariants({ variant: planDrafted ? "default" : "outline" }), "w-fit")}>
              {planDrafted ? "Confirm tier and plan" : "Open Plan & assign"}
            </Link>
          ) : (
            <WhoCan action="app/rfps/[rfp_id]/plan/actions.ts submitTierAndPlan" act="confirm the tier and plan" />
          )}
        </section>
      )}
    </>
  );

  // P2 (beauty pass): a section with nothing in it folds into one quiet line at the end, so
  // the page leads with what decides.
  const hasMissing = pkg.missing_information.length > 0 || pkg.material_assumptions.length > 0;
  const hasSimilar = record.lines.length > 0 || !!last;
  const hasAudit = runs.length > 0 || events.length > 0;
  let tailN = 7;
  const nMissing = hasMissing ? ++tailN : undefined;
  const nSimilar = hasSimilar ? ++tailN : undefined;
  const nAudit = hasAudit ? ++tailN : undefined;
  const nothing = [!hasMissing && "no missing information or assumptions", !hasSimilar && "no similar past bids yet", !hasAudit && "no runs recorded for this decision yet"].filter(Boolean) as string[];

  return (
    <PageFrame width="wide">
      <DecideKeys hasForm={canDecide && canWrite} />
      <SectionHeading
        title="Decision package"
        meta={
          <>
            Version {pkg.version} · {formatDateTime(pkg.generated_at)}
            {pkgRun && (
              <>
                {" · "}
                <TextLink inline href={`?ev=run:${pkgRun.id}`} scroll={false}>
                  Show the run
                </TextLink>
              </>
            )}
          </>
        }
        actions={canWrite ? generate : undefined}
      />

      <StageColumns rail={rail} railLabel="Recommendation and decision">
          {fromTheTeam(pkg.generated_at)}
          <div className="border-t border-border">
            <Section n={1} id="s-recommendation" title="Summary" ev={runEv}>
              {pkg.executive_summary ? <p className="max-w-[72ch] text-body text-pretty">{pkg.executive_summary}</p> : <Quiet>The package came back without a summary.</Quiet>}
            </Section>

            <Section n={2} id="s-deadline" title="Deadline and SLA" aside={sla.status === "pending_approval" ? <PendingApproval subject={`${sla.value}-hour SLA`} approver={sla.approver} href="/policy#decision.decision_sla_hours" /> : undefined}>
              <p className="text-table">
                {pkg.decision_due_at ? `Decide by ${formatDateTime(pkg.decision_due_at)}` : "No decision date on the package"} · SLA {sla.value} hours · Decision owner:{" "}
                {pkg.required_decision_owner_id && pkg.required_decision_owner_id !== "unassigned" ? who(pkg.required_decision_owner_id) : "not assigned"}
              </p>
              <Quiet>{slaConsequence({ due: pkg.decision_due_at, deadline: rfp.submission_deadline, decidedAt: final ? decidedAt(0) : null, now, fmt: monthDay })}</Quiet>
              {auth && (
                <p className="text-table">
                  Pre-decision work: <span className="font-semibold">{auth.effort_cap_hours} hours</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · authorized by {who(auth.authorized_by)} · {formatDateTime(auth.authorized_at)} · {lower(auth.status)}
                  </span>
                </p>
              )}
            </Section>

            <Section
              n={3}
              id="s-gates"
              title="Candidate blockers and conditions"
              ev={firstCite(gateLines)}
              aside={
                // Audit 2 RF-33: the link counts requirements marked as gates; with none, it would read "0 gates" above a condition.
                gateCount > 0 ? (
                  <TextLink href={`/rfps/${rfp_id}/requirements?filter=gates`} className="text-meta">
                    {gateCount === 1 ? "1 gate requirement" : `${gateCount} gate requirements`}
                  </TextLink>
                ) : undefined
              }
            >
              {gate.classification && (
                <p className="flex flex-wrap items-center gap-2 text-table">
                  Across the gates: <GovernanceChip {...encode("gate_classification", gate.classification)} suggested />
                </p>
              )}
              <Lines lines={gateLines} empty="No candidate blocker and no condition came back. A gate never closes an RFP on its own; a person reads it." />
            </Section>

            <Section n={4} id="s-attractiveness" title="Attractiveness" ev={firstCite(attrLines)} aside={reading(attr.level, "attractiveness")}>
              <Lines lines={attrLines} empty="No factors came back. That isn't the same as no factors." />
            </Section>

            <Section
              n={5}
              id="s-feasibility"
              title="Delivery feasibility"
              ev={firstCite(feasLines)}
              aside={
                <>
                  {reading(feas.level, "delivery_feasibility")}
                  {typeof feas.days_remaining === "number" && <span className="text-meta text-muted-foreground tabular-nums">{feas.days_remaining} days to the deadline</span>}
                </>
              }
            >
              <Lines lines={feasLines} empty="No factors came back. That isn't the same as feasible." />
            </Section>

            <Section n={6} id="s-risk" title="Risk" ev={firstCite(riskLines)} aside={risk.level && <span className="text-meta text-muted-foreground">{label(risk.level)}</span>}>
              <Lines lines={riskLines} empty="No factors came back. That isn't the same as no risk." />
              <ContractTermsList rfpId={rfp_id} terms={terms} />
            </Section>

            <Section n={7} id="s-tier" title="Support tier" ev={tierRec ? `run:${tierRec.ai_run_id}` : undefined}>
              {/* Audit FX-04c: what the tier decides, where it is first met. */}
              {tiers.length === 0 && <Quiet>The tier sets how much of the team this bid gets. White glove has a dedicated lead and custom work, Standard an assigned lead and templates, Automated lead oversight only.</Quiet>}
              {tierRec ? (
                <>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
                    <span>
                      Suggested: <span className="font-semibold">{label(tierRec.recommendation.recommended_tier)}</span>
                    </span>
                    <ConfidenceMeter value={tierRec.recommendation.confidence} />
                  </p>
                  <Quiet className="text-foreground">{tierRec.recommendation.rationale}</Quiet>
                  {tierRec.recommendation.capacity_impact && <Quiet>Capacity: {tierRec.recommendation.capacity_impact}</Quiet>}
                </>
              ) : (
                <p className="text-table">
                  From the package: <span className="font-semibold">{label(pkg.recommended_support_tier)}</span>
                </p>
              )}
              {tiers.map((t) => (
                <div key={t.support_tier_assignment_id} className="flex flex-col gap-1 text-table">
                  <p>
                    Assigned: <span className="font-semibold">{label(t.assigned_tier)}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {who(t.assigned_by)} · {formatDateTime(t.assigned_at)}
                      {t.override_flag && " · over the suggestion"}
                    </span>
                  </p>
                  {t.override_flag && <Quiet>The suggestion was {lower(t.recommended_tier)}. {t.override_reason}</Quiet>}
                  {t.deliverables.length > 0 && (
                    <details>
                      <summary className="w-fit cursor-pointer rounded-xs text-muted-foreground outline-none focus-visible:focus-ring">What this tier covers ({t.deliverables.length})</summary>
                      <div className="mt-1.5">
                        <Plain items={t.deliverables} empty="" />
                      </div>
                    </details>
                  )}
                </div>
              ))}
              {!tierRec && tiers.length === 0 && canAssignTier && canWrite && (
                <div>
                  <ActionButton
                    rfpId={rfp_id}
                    run={runTierRecommendation}
                    what="tier recommendation"
                    label="Run the tier recommendation"
                    busyLabel="Suggesting a support tier"
                    running={isJobLive(latestStepJob(db, rfp_id, "tier_recommendation"))}
                  />
                </div>
              )}
              <details className="text-table">
                <summary className="w-fit cursor-pointer rounded-xs text-muted-foreground outline-none focus-visible:focus-ring">What each tier covers</summary>
                <div className="mt-2 grid gap-3 @2xl:grid-cols-3">
                  {(Object.keys(TIER_DELIVERABLES) as Array<keyof typeof TIER_DELIVERABLES>).map((t) => (
                    <div key={t} className="flex flex-col gap-1">
                      <h3 className="text-meta font-semibold">{label(t)}</h3>
                      <Plain items={TIER_DELIVERABLES[t]} empty="" />
                    </div>
                  ))}
                </div>
                <p className="mt-2 flex items-center gap-2 text-meta text-muted-foreground">
                  Service packages are the vault&rsquo;s proposed set.{" "}
                  {policy.tiers.white_glove_min_annual_value_usd.status === "pending_approval" && <PendingApproval approver={policy.tiers.white_glove_min_annual_value_usd.approver} href="/policy#tiers.white_glove_min_annual_value_usd" />}
                </p>
              </details>
            </Section>

            {hasMissing && (
            <Section n={nMissing} id="s-missing" title="Missing information and assumptions">
              <div className="grid gap-3 @2xl:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <h3 className="text-meta font-semibold text-muted-foreground">Missing information</h3>
                  <Plain items={pkg.missing_information} empty="Nothing was flagged as missing." />
                </div>
                <div className="flex flex-col gap-1">
                  <h3 className="text-meta font-semibold text-muted-foreground">Assumptions this rests on</h3>
                  <Plain items={pkg.material_assumptions} empty="No assumptions were declared." />
                </div>
              </div>
            </Section>
            )}

            {hasSimilar && (
              <Section n={nSimilar} id="s-track-record" title="Similar past bids">
                <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} lossThemes={themesByBid} lastBid={last} />
              </Section>
            )}

            {hasAudit && (
            <Section n={nAudit} id="s-audit" title="Evidence and audit" ev={runEv}>
              <ul className="flex flex-col gap-1 text-table">
                {runs.map((r) => (
                  <li key={r.id}>
                    <TextLink href={`?ev=run:${r.id}`} scroll={false}>
                      {TASK_WORDS[r.task_id] ?? r.task_id} run
                    </TextLink>
                    <span className="text-muted-foreground">
                      {" "}
                      · {formatDateTime(r.generated_at)}
                    </span>
                  </li>
                ))}
                {events.map((e) => (
                  <li key={e.sequence}>
                    <TextLink href={`?ev=event:${e.sequence}`} scroll={false}>
                      {EVENT_WORDS[e.event_type] ?? label(e.event_type)}
                    </TextLink>
                    <span className="text-muted-foreground">
                      {" "}
                      · {e.actor_type === "user" ? who(e.actor_id) : "System"} · {formatDateTime(e.event_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
            )}
            {nothing.length > 0 && (
              <p className="border-t border-border py-4 pl-7 text-table text-pretty text-muted-foreground">
                {nothing.join(", ").replace(/^./, (c) => c.toUpperCase())}.
              </p>
            )}
          </div>

          {/* P2: the what-if weights are for the curious; they open on request. */}
          <details className="group/whatif flex flex-col gap-3 border-t border-border pt-4">
            <summary className="w-fit cursor-pointer rounded-xs text-table font-semibold outline-none focus-visible:focus-ring">What-if weights</summary>
            <p className="mt-1 text-meta text-muted-foreground">Drag one to see how the suggestion shifts if it mattered more. Nothing is saved and no model runs.</p>
            <div className="mt-3">
              <WeightSliders scores={scores} initialWeights={{ ...policy.decision.dimension_weights.value }} judgeAdapter={v.judgeAdapter} systemRecommendation={pkg.recommended_decision} />
            </div>
          </details>
    </StageColumns>
    </PageFrame>
  );
}
