import { instantMs } from "@/lib/time/zone";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { actorLabel, whoActedOn } from "@/lib/activity/actor-kind";
import { ClockAlert, Scale } from "lucide-react";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { DecideKeys } from "@/components/decide/decide-keys";
import { DecisionForm } from "@/components/decide/decision-form";
import { SetTierForm } from "@/components/decide/set-tier-form";
import { ReviseDecision } from "@/components/decide/revise-decision";
import { PreDecisionForm } from "@/components/decide/predecision-form";
import { Lines, Plain, Quiet, Section } from "@/components/decide/section";
import { TrackRecordList } from "@/components/decide/track-record";
import { WeightSliders } from "@/components/decide/weight-sliders";
import { eventTime } from "@/lib/format/deadline";
import { label } from "@/components/rfp/labels";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Meter } from "@/components/tsi/meter";
import { goNoGoSummary } from "@/lib/decide/go-no-go";
import { fitShares } from "@/lib/rfp/overview";
import { PageFrame } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { WhoCan } from "@/components/shell/who-can";
import { cn } from "@/lib/utils";
import { policy } from "@/config/policy";
import { getDb } from "@/lib/domain/db";
import { canDecide as decidable, canRevise } from "@/lib/decide/decision";
import { decisionView, factorLines, pursueForm, slaConsequence } from "@/lib/decide/decision-view";
import type { DimensionName } from "@/lib/decide/rank";
import { TIER_DELIVERABLES } from "@/lib/decide/tier";
import { planFor, TIER_CHANGE_STATES } from "@/lib/decide/plan";
import { buttonVariants } from "@/components/ui/button";
import { ContractTermsList } from "@/components/decide/contract-terms";
import { decisionRecord } from "@/lib/decide/decision-record";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { monthDay } from "@/lib/format/date";
import { packageDaysLeft } from "@/lib/decide/package-words";
import { actorName } from "@/lib/shell/people";
import { pursueWaitsOnTriage } from "@/lib/ingest/stage-checks";
import { submitTier } from "../plan/actions";
import { addPackageNote, runDecisionPackage, runTierRecommendation, reviseBidDecision, submitBidDecision, submitPreDecisionAuthorization } from "./actions";
import { AddPackageNote } from "@/components/decide/add-package-note";
import { TeamNoteList } from "@/components/decide/team-notes";
import { notesAfter, TEAM_NOTE_MAX, teamNotes } from "@/lib/decide/team-notes";
import { teamNoteWords } from "@/lib/go-no-go/words";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesRfpEdits } from "@/lib/shell/who-can";

export const metadata = { title: "Decision · Signet" };
export const dynamic = "force-dynamic";

const lower = (v: string | null | undefined) => label(v).toLowerCase();
const EVENT_WORDS: Record<string, string> = {
  "decision_package.generated": "Decision package generated",
  "predecision_work.authorized": "Pre-decision work authorized",
  "bid_decision.recorded": "Bid decision recorded",
  "support_tier.assigned": "Support tier assigned",
  "support_tier.overridden": "Support tier assigned, different from the suggestion",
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
  // A viewer sees the record, not the acts; one line says who can.
  const { rfp_id } = await params;
  const db = getDb();
  const canWrite = await seesRfpEdits(db, rfp_id);
  const v = decisionView(db, rfp_id);
  if (!v) notFound();
  const { record, lessons, themesByBid, terms, last } = await decisionRecord(db, rfp_id);
  const lob = label(v.rfp.line_of_business);
  // The past-bid and library shares moved here from Overview's analysis card; same read, nothing recomputed.
  const fit = fitShares(goNoGoSummary(db, rfp_id, new Date()), v.rfp);
  const { rfp, pkg, decisions, auth, tiers, tierRec, runs, events, gateCount } = v;
  const roster = new Map(v.roster.map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const actedBy = whoActedOn(db, v.events, roster);
  const notes = teamNotes(db, rfp_id);
  const closed = rfp.lifecycle_state.endsWith("_closed");
  // The pursue form's props, as the always-human card on Ask draws them too.
  const form = pursueForm(v);

  /**
   * D-194 "From the team": above the package, the team's notes in their own
   * words, and the one link that adds one. Drawn once there is a note; until then the link stands alone.
   */
  const canAddNote = canWrite && !closed;
  const addNote = canAddNote ? <AddPackageNote rfpId={rfp_id} actorName={signed.name} max={TEAM_NOTE_MAX} add={addPackageNote} /> : null;
  // With no notes yet, "Add a note for the package" sits at the foot of the page's first card: a card holding only that link would be a single line in a box.
  const firstNoteLink = notes.length ? null : addNote && <div className="border-t border-divider pt-3">{addNote}</div>;
  const fromTheTeam = (after: string | null) => {
    if (!notes.length) return null;
    const late = after ? notesAfter(notes, after) : 0;
    return (
      <Card id="team-h" title="From the team" bodyClassName="flex flex-col gap-3 p-4">
        <TeamNoteList notes={notes.map((n) => teamNoteWords(n, who, zone))} />
        {late > 0 && (
          <Quiet>
            {late === notes.length ? (late === 1 ? "This note came" : "These notes came") : `${late} of these notes came`} after this version of the package. Generate a new version for the package to weigh {late === 1 ? "it" : "them"}.
          </Quiet>
        )}
        {addNote}
      </Card>
    );
  };

  const canDecide = decidable(rfp.lifecycle_state);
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
      // D-545: with no package the decision form is on the page, and it is the one primary.
      variant={pkg || (canDecide && canWrite) ? "outline" : "default"}
      running={running}
    />
  );

  if (!pkg) {
    // D-545: no decision waits on a package. One recorded without it shows here as the decision.
    const passed = decisions[0] ?? null;
    const canPass = canDecide && canWrite;
    return (
      <PageFrame width="reading" className="gap-card-gap">
        {passed ? (
          <Card id="verdict-h" title={label(passed.decision)} bodyClassName="flex flex-col gap-1.5 p-4">
            <p className="text-meta text-muted-foreground">
              {who(passed.decision_owner_id)} · {eventTime(passed.decided_at)} · recorded without a decision package
            </p>
            <p className="text-table text-pretty">{passed.rationale}</p>
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-table">
              <TextLink href={`/rfps/${rfp_id}/decision/summary`}>Go/no-go summary</TextLink>
              {canAssignTier && <TextLink href={`/rfps/${rfp_id}/plan#tier-h`}>Open Plan & assign</TextLink>}
            </p>
            {firstNoteLink}
          </Card>
        ) : (
          <Card id="package-h" title="Decision package" bodyClassName="px-4">
            <EmptyState icon={Scale}
              variant="panel"
              title="No decision package yet. Generate it after Signet has read the RFP. You do not need one to record the decision."
              action={canWrite ? generate : <WhoCan action="app/rfps/[rfp_id]/decision/actions.ts runDecisionPackage" act="generate the package" />}
            />
            {firstNoteLink && <div className="pb-4">{firstNoteLink}</div>}
          </Card>
        )}
        {fromTheTeam(null)}
        {canPass && (
          <Card id="pass-h" title="Record pursue decision" bodyClassName="flex flex-col gap-3 p-4">
            {pursueWaitsOnTriage(db, rfp_id) && (
              <Quiet>
                A pursue waits on the Triage checks. Confirm them on <TextLink inline href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>; a no-pursue does not.
              </Quiet>
            )}
            <DecisionForm rfpId={rfp_id} actorId={signed.actorId} {...form} submit={submitBidDecision} />
          </Card>
        )}
        <Card id="track-record-h" title="Similar past bids" bodyClassName="p-4">
          <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} lossThemes={themesByBid} lastBid={last} />
        </Card>
      </PageFrame>
    );
  }

  const gate = (pkg.gate_summary ?? {}) as Summary;
  const attr = (pkg.attractiveness_summary ?? {}) as Summary;
  const feas = (pkg.delivery_feasibility_summary ?? {}) as Summary;
  const risk = (pkg.risk_summary ?? {}) as Summary;
  const scores = pkg.dimension_scores as Partial<Record<DimensionName, number>>;
  const final = decisions[0] ?? null;
  // The rail, section 2 and section 10 read one clock. The recorded event is what the
  // audit trail and Activity show, so each decision's time comes from it (newest first, like decisions).
  const decisionEvents = events.filter((e) => e.event_type === "bid_decision.recorded");
  const decidedAt = (i: number) => (decisionEvents.length === decisions.length ? decisionEvents[i]!.event_at : decisions[i]!.decided_at);
  // Section 5 reads the same clock: each tier's time is its support_tier event, the row Activity shows (newest first, like tiers).
  const tierEvents = events.filter((e) => e.event_type === "support_tier.assigned" || e.event_type === "support_tier.overridden");
  const tierAt = (i: number) => (tierEvents.length === tiers.length ? tierEvents[i]!.event_at : tiers[i]!.assigned_at);
  // D-220: past confirming, the tier stays the person's to change until the package goes out; section 5 owns that act.
  const canChangeTier = canWrite && tiers.length > 0 && (TIER_CHANGE_STATES as readonly string[]).includes(rfp.lifecycle_state);
  const runEv = pkgRun ? `run:${pkgRun.id}` : undefined;
  const firstCite = (...groups: ReturnType<typeof factorLines>[]) => groups.flat().find((l) => l.cites.length)?.cites[0]?.ev ?? runEv;

  const gateLines = [...factorLines("Possible blocker", gate.blockers), ...factorLines("Condition", gate.conditions)];
  const attrLines = [...factorLines("Factor", attr.positive_factors), ...factorLines("Concern", attr.concerns)];
  const feasLines = factorLines("Factor", feas.factors);
  const riskLines = factorLines("", risk.risks);
  const sla = policy.decision.decision_sla_hours;
  const tierSuggested = tierRec?.recommendation.recommended_tier ?? pkg.recommended_support_tier;
  const planDrafted = canAssignTier && planFor(db, rfp_id).milestones.length > 0;
  const planRunning = canAssignTier && isJobLive(latestStepJob(db, rfp_id, "plan"));
  const now = new Date();
  const overdue = !final && !!pkg.decision_due_at && instantMs(pkg.decision_due_at, rfp.submission_timezone) < now.getTime();

  /** The level in words, then the judge's score as a bar out of 5. "Unknown" beside a score contradicts the bar, so it shows only unscored. */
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

  // D-091: a super admin revises the decision in force until the plan starts.
  const revisable = !!final && canRevise(rfp.lifecycle_state) && (await seesSuperAdminEdits());

  const leadership = (
    // D-363: the link names the page, so the block has no heading.
    <section className="border-t border-divider pt-4 first:border-t-0 first:pt-0">
      <p className="text-table text-pretty">
        <TextLink href={`/rfps/${rfp_id}/decision/summary`}>Go/no-go summary</TextLink>
      </p>
    </section>
  );

  // The system's read is a flush row like Fit and risk's (muted label, value, confidence), never a box in the card;
  // rule 12's dashed edge and word ride on the value as the suggested tag.
  const suggestion = (
    <RailBlock id="rec-h" label="Signet's read">
      <p className="flex flex-wrap items-center gap-2 text-table font-semibold">
        {label(pkg.recommended_decision)}
        <SuggestedTag />
      </p>
      <ConfidenceMeter value={pkg.recommendation_confidence} showName />
    </RailBlock>
  );

  const rail = (
    <>
      {/* With no decision yet the rail leads with the suggestion and the form that records it; no "not recorded" line. */}
      {!final && suggestion}
      {(final || !!pkg.decision_due_at) && (
      <RailBlock id="verdict-h" label="Decision">
        {final ? (
          <>
            {/* The recorded decision leads the rail as its one figure; who, when and why follow. */}
            <p className="text-title-sm font-semibold">{label(final.decision)}</p>
            <p className="text-meta text-muted-foreground">
              Recorded by {who(final.decision_owner_id)} · {eventTime(decidedAt(0))}
              {final.override_flag && <> · Signet suggested: {lower(final.system_recommendation)}</>}
            </p>
            <p className="text-table text-pretty">{final.rationale}</p>
            {final.override_reason && final.override_reason !== final.rationale && <Quiet>Override reason: {final.override_reason}</Quiet>}
            {final.conditions.length > 0 && <Quiet>Conditions: {final.conditions.join("; ")}</Quiet>}
            {final.next_action && tiers.length === 0 && <Quiet>Next: {final.next_action}</Quiet>}
            {revisable && (
              <ReviseDecision rfpId={rfp_id} actorId={signed.actorId} {...form} revise={reviseBidDecision} />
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
                        · {who(d.decision_owner_id)} · {eventTime(decidedAt(i + 1))}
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
            {pkg.decision_due_at && (
              <p className={cn("flex items-center gap-1.5 text-table", overdue ? "font-semibold text-foreground" : "text-muted-foreground")}>
                {overdue && <ClockAlert aria-hidden className="size-3.5 shrink-0" />}
                {overdue ? "Late, was due" : "Decide by"} {eventTime(pkg.decision_due_at)}
              </p>
            )}
          </>
        )}
      </RailBlock>
      )}
      {final && suggestion}

      {/* While the decision is open, its form follows the Decision block and the leadership link waits at the end. */}
      {!canDecide && leadership}

      {canDecide && (
        <section aria-labelledby="pursue-h" className="flex flex-col gap-3 border-t border-divider pt-4">
          <h2 id="pursue-h" className="text-title-sm font-semibold">
            Record pursue decision
          </h2>
          {pursueWaitsOnTriage(db, rfp_id) && (
            <Quiet>
              A pursue waits on the Triage checks. Confirm them on <TextLink inline href={`/rfps/${rfp_id}/package`}>Triage › Files and checks</TextLink>; a no-pursue does not.
            </Quiet>
          )}
          {canWrite ? (
            <DecisionForm rfpId={rfp_id} actorId={signed.actorId} {...form} submit={submitBidDecision} />
          ) : (
            <WhoCan action="app/rfps/[rfp_id]/decision/actions.ts submitBidDecision" act="record the pursue decision" />
          )}
        </section>
      )}
      {!canDecide && !final && (
        <Quiet className="border-t border-divider pt-4">
          {rfp.lifecycle_state.endsWith("_closed") ? "This RFP closed without a pursue decision." : "No pursue decision is open on this RFP yet."}
        </Quiet>
      )}

      {canAuthorize && canWrite && (
        <details className="group/pre border-t border-divider pt-4">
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
              primary={!(canDecide && canWrite)}
            />
          </div>
        </details>
      )}

      {canAssignTier && (
        <section aria-labelledby="tier-h" className="flex flex-col gap-3 border-t border-divider pt-4">
          {/* The tier is confirmed with the plan drafted for it, on Plan & assign. */}
          <h2 id="tier-h" className="text-title-sm font-semibold">
            Confirm tier and plan
          </h2>
          <p className="text-table text-pretty">
            Suggested: <span className="font-semibold">{label(tierSuggested)}</span>
            <span className="text-muted-foreground">
              {planDrafted ? ". The plan is drafted for it." : planRunning ? ". The plan is being drafted for it." : ". The plan is not drafted yet."}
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
      {canDecide && leadership}
    </>
  );

  // A section with nothing in it folds into one quiet line at the foot of Evidence and audit, so
  // the page leads with what decides.
  const hasMissing = pkg.missing_information.length > 0 || pkg.material_assumptions.length > 0;
  const hasSimilar = record.lines.length > 0 || !!last || fit.length > 0;
  const hasAudit = runs.length > 0 || events.length > 0;
  let tailN = 5;
  const nMissing = hasMissing ? ++tailN : undefined;
  const nSimilar = hasSimilar ? ++tailN : undefined;
  const nAudit = ++tailN;
  const nothing = [!hasMissing && "no missing information or assumptions", !hasSimilar && "no similar past bids yet", !hasAudit && "no runs recorded for this decision yet"].filter(Boolean) as string[];

  return (
    <PageFrame width="full" className="gap-card-gap">
      <DecideKeys hasForm={canDecide && canWrite} />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-table font-normal text-muted-foreground tabular-nums">
          <span className="font-semibold text-foreground">Decision package</span> · version {pkg.version} · {eventTime(pkg.generated_at)}
            {pkgRun && (
              <>
                {" · "}
                <TextLink inline href={`?ev=run:${pkgRun.id}`} scroll={false}>
                  Show the run
                </TextLink>
              </>
            )}
        </h2>
        {canWrite && generate}
      </div>

      <StageColumns rail={rail} railLabel="Recommendation and decision">
          {fromTheTeam(pkg.generated_at)}
          <div className="flex flex-col gap-card-gap">
            <Section n={1} id="s-recommendation" title="Summary" ev={runEv}>
              {pkg.executive_summary ? <p className="max-w-[72ch] text-body text-pretty">{pkg.executive_summary}</p> : <Quiet>The package came back without a summary.</Quiet>}
              {/* The what-if weights are for the curious: they open on request, under the suggestion they move. */}
              <details className="group/whatif border-t border-divider pt-3">
                <summary className="w-fit cursor-pointer list-none rounded-xs text-table outline-none focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                  <span className="prose-link group-open/whatif:hidden">Try other weights</span>
                  <span className="prose-link hidden group-open/whatif:inline">Hide the weights</span>
                </summary>
                <p className="mt-2 text-meta text-muted-foreground">Drag one to see how the suggestion shifts if it mattered more. Nothing is saved and no model runs.</p>
                <div className="mt-3">
                  <WeightSliders scores={scores} initialWeights={{ ...policy.decision.dimension_weights.value }} judgeAdapter={v.judgeAdapter} systemRecommendation={pkg.recommended_decision} />
                </div>
              </details>
              {firstNoteLink}
            </Section>

            <Section n={2} id="s-deadline" title="Deadline and SLA">
              {sla.status === "pending_approval" && (
                <div className="flex flex-wrap items-center gap-2">
                  <PendingApproval subject={`${sla.value}-hour SLA`} approver={sla.approver} href="/policy#decision.decision_sla_hours" />
                </div>
              )}
              <p className="text-table">
                {pkg.decision_due_at ? `Decide by ${eventTime(pkg.decision_due_at)}` : "No decision date on the package"} · SLA {sla.value} hours · Decision owner:{" "}
                {pkg.required_decision_owner_id && pkg.required_decision_owner_id !== "unassigned" ? who(pkg.required_decision_owner_id) : "not assigned"}
              </p>
              <Quiet>{slaConsequence({ due: pkg.decision_due_at, deadline: rfp.submission_deadline, decidedAt: final ? decidedAt(0) : null, now, fmt: monthDay, zone: rfp.submission_timezone, slaPending: sla.status === "pending_approval" })}</Quiet>
              {auth && (
                <p className="text-table">
                  Pre-decision work: <span className="font-semibold">{auth.effort_cap_hours} hours</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · authorized by {who(auth.authorized_by)} · {eventTime(auth.authorized_at)} · {lower(auth.status)}
                  </span>
                </p>
              )}
            </Section>

            <Section n={3} id="s-gates" title="Possible blockers and conditions" ev={firstCite(gateLines)}>
              {gate.classification && (
                <p className="flex flex-wrap items-center gap-2 text-table">
                  Across the gates: <GovernanceChip {...encode("gate_classification", gate.classification)} suggested />
                  {/* The link counts requirements marked as gates; with none, it would read "0 gates" above a condition. */}
                  {gateCount > 0 && (
                    <TextLink href={`/rfps/${rfp_id}/requirements?filter=gates`} className="text-meta">
                      {gateCount === 1 ? "1 gate requirement" : `${gateCount} gate requirements`}
                    </TextLink>
                  )}
                </p>
              )}
              <Lines lines={gateLines} empty="The check found no possible blocker and no condition. A gate never closes an RFP by itself. A person decides." />
            </Section>

            <Section n={4} id="s-fit" title="Fit and risk" ev={firstCite(attrLines, feasLines, riskLines)} aside={risk.level && <span className="text-meta text-muted-foreground">{label(risk.level)} risk</span>}>
              <div className="flex flex-col gap-1.5">
                <h3 className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-table font-semibold">
                  Attractiveness {reading(attr.level, "attractiveness")}
                </h3>
                <Lines lines={attrLines} empty="The check found no factors. This does not mean there are none." />
              </div>
              <div className="flex flex-col gap-1.5 border-t border-divider pt-2.5">
                <h3 className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-table font-semibold">
                  Delivery feasibility {reading(feas.level, "delivery_feasibility")}
                  {typeof feas.days_remaining === "number" && <span className="text-meta font-normal text-muted-foreground tabular-nums">{packageDaysLeft(feas.days_remaining, pkg.generated_at)}</span>}
                </h3>
                <Lines lines={feasLines} empty="The check found no factors. This does not mean the work is feasible." />
              </div>
              <div className="flex flex-col gap-1.5 border-t border-divider pt-2.5">
                <h3 className="text-table font-semibold">Risk</h3>
                <Lines lines={riskLines} empty="The check found no factors. This does not mean there is no risk." />
              </div>
              <ContractTermsList rfpId={rfp_id} terms={terms} />
            </Section>

            <Section n={5} id="s-tier" title="Support tier" ev={tierRec ? `run:${tierRec.ai_run_id}` : undefined}>
              {/* What the tier decides, where it is first met. */}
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
              {tiers.map((t, i) => (
                <div key={t.support_tier_assignment_id} className="flex flex-col gap-1 text-table">
                  <p>
                    Assigned: <span className="font-semibold">{label(t.assigned_tier)}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {who(t.assigned_by)} · {eventTime(tierAt(i))}
                      {t.override_flag && " · different from the suggestion"}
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
              {canChangeTier && (
                <details className="group/tier">
                  <summary className="w-fit cursor-pointer list-none rounded-xs text-table outline-none select-none focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                    <span className="prose-link group-open/tier:hidden">Change the tier</span>
                    <span className="prose-link hidden group-open/tier:inline">Keep the tier</span>
                  </summary>
                  <div className="mt-3 max-w-measure">
                    <SetTierForm rfpId={rfp_id} actorName={signed.name} recommendedTier={tierSuggested} currentTier={rfp.support_tier ?? tiers[0]!.assigned_tier} toDrafting={false} submit={submitTier} />
                  </div>
                </details>
              )}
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
                  <h3 className="text-meta font-semibold text-muted-foreground">Assumptions behind this suggestion</h3>
                  <Plain items={pkg.material_assumptions} empty="No assumptions were declared." />
                </div>
              </div>
            </Section>
            )}

            {hasSimilar && (
              <Section n={nSimilar} id="s-track-record" title="Similar past bids">
                {fit.length > 0 && (
                  <ul className="flex flex-col gap-2 border-b border-divider p-4 @3xl:grid @3xl:grid-cols-3 @3xl:gap-6">
                    {fit.map((f) => (
                      <li key={f.label} className="flex min-w-0 flex-col gap-1">
                        <span className="flex justify-between gap-3 text-table">
                          <span className="min-w-0 truncate text-muted-foreground">{f.label}</span>
                          <span className="shrink-0 font-semibold tabular-nums">{f.value}</span>
                        </span>
                        {f.share !== null && <Meter value={f.share} label={f.label} barClassName="w-full" className="w-full" />}
                      </li>
                    ))}
                  </ul>
                )}
                <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} lossThemes={themesByBid} lastBid={last} />
              </Section>
            )}

            <Section
              n={nAudit}
              id="s-audit"
              title="Evidence and audit"
              ev={runEv}
              // What has nothing in it is said in the band, so an empty section is its band alone.
              meta={nothing.length > 0 ? `${nothing.join(", ").replace(/^./, (c) => c.toUpperCase())}.` : undefined}
            >
              {hasAudit && (
              <div className="flex flex-col gap-1 text-table">
                {/* Activity has no filter by decision package, so this keeps a short summary: the counts, the latest three, and the whole trail one link away. */}
                <p>
                  {runs.length} {runs.length === 1 ? "run" : "runs"} and {events.length} {events.length === 1 ? "event" : "events"} on this decision.
                </p>
                <ul className="flex flex-col gap-1">
                  {runs.slice(-1).map((r) => (
                    <li key={r.id}>
                      <TextLink href={`?ev=run:${r.id}`} scroll={false}>
                        {TASK_WORDS[r.task_id] ?? r.task_id} run
                      </TextLink>
                      <span className="text-muted-foreground"> · {eventTime(r.generated_at)}</span>
                    </li>
                  ))}
                  {events.slice(-3).map((e) => (
                    <li key={e.sequence}>
                      <TextLink href={`?ev=event:${e.sequence}`} scroll={false}>
                        {EVENT_WORDS[e.event_type] ?? label(e.event_type)}
                      </TextLink>
                      <span className="text-muted-foreground">
                        {" "}
                        · {actorLabel(actedBy(e))} · {eventTime(e.event_at)}
                      </span>
                    </li>
                  ))}
                </ul>
                <TextLink href={`/rfps/${rfp_id}/timeline`} className="w-fit">
                  All activity on this RFP
                </TextLink>
              </div>
              )}
            </Section>
          </div>

    </StageColumns>
    </PageFrame>
  );
}
