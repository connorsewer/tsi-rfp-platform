import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/decide/action-button";
import { DecideKeys } from "@/components/decide/decide-keys";
import { DecisionForm } from "@/components/decide/decision-form";
import { PreDecisionForm } from "@/components/decide/predecision-form";
import { Lines, Plain, Quiet, Section } from "@/components/decide/section";
import { TierForm } from "@/components/decide/tier-form";
import { TrackRecordList } from "@/components/decide/track-record";
import { WeightSliders } from "@/components/decide/weight-sliders";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { PendingApproval } from "@/components/tsi/pending-approval";
import { Tag } from "@/components/tsi/state-pill";
import { policy } from "@/config/policy";
import { getDb } from "@/lib/domain/db";
import { NEXT_ACTION } from "@/lib/decide/decision";
import { decisionView, factorLines, slaConsequence } from "@/lib/decide/decision-view";
import type { DimensionName } from "@/lib/decide/rank";
import { TIER_DELIVERABLES } from "@/lib/decide/tier";
import { lossText, lossThemes, winningMaterial } from "@/lib/outcomes/lessons";
import { readLossThemes } from "@/lib/outcomes/loss-judge";
import { gateway } from "@/lib/ai-gateway/index";
import { trackRecord } from "@/lib/outcomes/outcomes";
import { contractTerms } from "@/lib/write/contract-positions";
import { ContractTermsList } from "@/components/decide/contract-terms";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import { actorName } from "@/lib/shell/people";
import { runDecisionPackage, runTierRecommendation, submitBidDecision, submitPreDecisionAuthorization, submitTierAssignment } from "./actions";

export const metadata = { title: "Decision · TSI RFX" };
export const dynamic = "force-dynamic";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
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

/** A decided value: solid, neutral, with the person's name. Decisions aren't verdicts. */
function Recorded({ value, by }: { value: string; by: string }) {
  return <GovernanceChip family="neutral" icon="user-check" label={label(value)} by={by} />;
}

function Suggested({ value }: { value: string }) {
  return <GovernanceChip family="neutral" icon="circle-dashed" label={label(value)} suggested />;
}

/**
 * docs/ui/pages/decide.md Decision (WO-UI-24). The package in the order a decision is
 * made, as one numbered reading column, then the forms in the order they become possible.
 */
export default async function DecisionPage({ params }: PageProps<"/rfps/[rfp_id]/decision">) {
  const { rfp_id } = await params;
  const db = getDb();
  const v = decisionView(db, rfp_id);
  if (!v) notFound();
  // Themes read every similar loss, not only the lines listed. One read of the track record (audit D-06).
  const all = trackRecord(db, rfp_id, Infinity);
  const record = { ...all, lines: all.lines.slice(0, 6) };
  const losses = all.lines.filter((l) => l.final_outcome === "lost");
  // D-040: Jev's themes, read when the loss was recorded (readLossOnRecord). The page only reads stored themes, so opening it spends nothing.
  const jev = await readLossThemes(db, gateway, losses.map(lossText), { rfp_id, correlation_id: `loss-themes-${rfp_id}`, read_new: false });
  const lessons = { lost: losses.length, themes: lossThemes(all, jev), material: winningMaterial(db, rfp_id) };
  const terms = contractTerms(db, rfp_id);
  const lob = label(v.rfp.line_of_business);
  const { rfp, pkg, decisions, auth, tiers, tierRec, runs, events, gateCount } = v;
  const roster = new Map(v.roster.map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);

  const canDecide = rfp.lifecycle_state === "decision_pending" || rfp.lifecycle_state === "work_started_decision_pending";
  const canAuthorize = rfp.lifecycle_state === "decision_pending";
  const canAssignTier = rfp.lifecycle_state === "pursue_approved" || rfp.lifecycle_state === "tier_assigned";
  const actOpen = canDecide || canAuthorize || canAssignTier;
  const pkgRun = runs.find((r) => r.id === pkg?.ai_run_id);

  const toolbar = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-2">
      <p className="text-[13px] text-muted-foreground">
        {pkg ? (
          <>
            Decision package version {pkg.version}, generated {formatDateTime(pkg.generated_at)}
            {pkgRun && (
              <>
                {" · "}
                <Link href={`?ev=run:${pkgRun.id}`} scroll={false} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                  Show the run
                </Link>
              </>
            )}
          </>
        ) : (
          "The recommendation is the system's. The decision is a person's, with their name and reasoning on it."
        )}
      </p>
      <div className="ml-auto">
        <ActionButton
          rfpId={rfp_id}
          run={runDecisionPackage}
          what="package"
          label={pkg ? "Generate a new version" : "Generate the decision package"}
          busyLabel="Writing the decision package"
          variant={pkg ? "outline" : "default"}
          running={isJobLive(latestStepJob(db, rfp_id, "decision_package"))}
        />
      </div>
    </div>
  );

  if (!pkg) {
    return (
      <div className="flex max-w-[68ch] flex-col gap-3">
        {toolbar}
        <p className="rounded-md border border-border bg-surface px-4 py-8 text-[13px] text-muted-foreground">No decision package yet. Generate one once extraction has run.</p>
        <section aria-labelledby="track-record-h" className="flex flex-col gap-2 pt-2">
          <h2 id="track-record-h" className="text-[13px] font-medium">
            Track record
          </h2>
          <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} />
        </section>
      </div>
    );
  }

  const gate = (pkg.gate_summary ?? {}) as Summary;
  const attr = (pkg.attractiveness_summary ?? {}) as Summary;
  const feas = (pkg.delivery_feasibility_summary ?? {}) as Summary;
  const risk = (pkg.risk_summary ?? {}) as Summary;
  const scores = pkg.dimension_scores as Partial<Record<DimensionName, number>>;
  const final = decisions[0] ?? null;
  const runEv = pkgRun ? `run:${pkgRun.id}` : undefined;
  const firstCite = (...groups: ReturnType<typeof factorLines>[]) => groups.flat().find((l) => l.cites.length)?.cites[0]?.ev ?? runEv;

  const gateLines = [...factorLines("Candidate blocker", gate.blockers), ...factorLines("Condition", gate.conditions)];
  const attrLines = [...factorLines("Factor", attr.positive_factors), ...factorLines("Concern", attr.concerns)];
  const feasLines = factorLines("Factor", feas.factors);
  const riskLines = factorLines("Risk", risk.risks);
  const sla = policy.decision.decision_sla_hours;
  const tierSuggested = tierRec?.recommendation.recommended_tier ?? pkg.recommended_support_tier;

  const score = (d: DimensionName) =>
    typeof scores[d] === "number" ? (
      <span className="text-xs text-muted-foreground tabular-nums">judge {scores[d]!.toFixed(2)} of 5</span>
    ) : (
      <span className="text-xs text-muted-foreground">not scored</span>
    );

  return (
    <div className="@container flex max-w-[68ch] flex-col">
      <DecideKeys hasForm={canDecide} />
      {toolbar}

      <div className="rounded-md border border-border bg-surface px-3">
        <Section n={1} id="s-recommendation" title="Recommendation" ev={runEv}>
          <p className="flex flex-wrap items-center gap-2 text-[13px]">
            System recommendation: <Suggested value={pkg.recommended_decision} />
            <ConfidenceMeter value={pkg.recommendation_confidence} />
          </p>
          {pkg.executive_summary && <p className="text-[13px] text-pretty">{pkg.executive_summary}</p>}
          <div className="mt-1 flex flex-col gap-1.5 rounded-sm bg-surface-subtle px-3 py-2 text-[13px]">
            {final ? (
              <>
                <p className="flex flex-wrap items-center gap-2">
                  Final decision: <Recorded value={final.decision} by={who(final.decision_owner_id)} />
                  <span className="text-muted-foreground">{formatDateTime(final.decided_at)}</span>
                  {final.override_flag && <Tag>Override</Tag>}
                </p>
                <p className="text-muted-foreground">
                  Recorded {lower(final.decision)}. The system suggested {lower(final.system_recommendation)}. {label(final.decision_source)} lane.
                </p>
                <p className="text-pretty">{final.rationale}</p>
                {final.override_reason && final.override_reason !== final.rationale && <p className="text-pretty text-muted-foreground">Override reason: {final.override_reason}</p>}
                {final.conditions.length > 0 && <p className="text-pretty text-muted-foreground">Conditions: {final.conditions.join("; ")}</p>}
                {final.next_action && <p className="text-muted-foreground">Next action: {final.next_action}</p>}
              </>
            ) : (
              <p className="text-muted-foreground">Final decision: not yet recorded</p>
            )}
          </div>
          {decisions.length > 1 && (
            <details className="text-[13px]">
              <summary className="cursor-pointer text-muted-foreground">Earlier decisions ({decisions.length - 1})</summary>
              <ul className="mt-1.5 flex flex-col gap-1">
                {decisions.slice(1).map((d) => (
                  <li key={d.bid_decision_id} className="flex flex-wrap items-center gap-2">
                    <Recorded value={d.decision} by={who(d.decision_owner_id)} />
                    <span className="text-muted-foreground">{formatDateTime(d.decided_at)}</span>
                    {d.override_flag && <Tag>Override</Tag>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Section>
      </div>

      {(canDecide || !final) && (
        <section aria-labelledby="pursue-h" className="mt-6 flex flex-col gap-3">
          <h2 id="pursue-h" className="text-[13px] font-semibold">
            Record the pursue decision
          </h2>
          {canDecide ? (
            <DecisionForm
              rfpId={rfp_id}
              actorId={DEMO_ACTOR_ID}
              systemRecommendation={pkg.recommended_decision}
              decisionPackageId={pkg.decision_package_id}
              executives={v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }))}
              evidence={[
                { value: `package:${pkg.decision_package_id}:gates`, label: "Blockers and conditions" },
                { value: `package:${pkg.decision_package_id}:attractiveness`, label: "Attractiveness" },
                { value: `package:${pkg.decision_package_id}:feasibility`, label: "Feasibility" },
                { value: `package:${pkg.decision_package_id}:risk`, label: "Risk" },
                { value: `package:${pkg.decision_package_id}:tier`, label: "Support tier" },
                { value: `package:${pkg.decision_package_id}:missing`, label: "Missing information" },
              ]}
              nextActions={NEXT_ACTION}
              submit={submitBidDecision}
            />
          ) : (
            <Quiet>
              {final ? "The decision above is the record. " : ""}A decision is recorded only while one is pending. This RFP reads {lower(rfp.lifecycle_state)}.
            </Quiet>
          )}
        </section>
      )}

      {canAuthorize && (
        <section aria-labelledby="pre-h" className="mt-6 flex flex-col gap-3 border-t border-border pt-5">
          <h2 id="pre-h" className="text-[13px] font-semibold">
            Or authorize work before the decision
          </h2>
          <PreDecisionForm
            rfpId={rfp_id}
            actorId={DEMO_ACTOR_ID}
            defaultCapHours={policy.decision.pre_decision_effort_cap_hours.value}
            capApprover={policy.decision.pre_decision_effort_cap_hours.approver}
            permitted={policy.decision.pre_decision_permitted_task_types.value}
            prohibited={policy.decision.pre_decision_prohibited_task_types.value}
            submit={submitPreDecisionAuthorization}
          />
        </section>
      )}

      {canAssignTier && (
        <section aria-labelledby="tier-h" className="mt-6 flex flex-col gap-3 border-t border-border pt-5">
          <h2 id="tier-h" className="text-[13px] font-semibold">
            Assign the support tier
          </h2>
          <TierForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} recommendedTier={tierSuggested} submit={submitTierAssignment} />
          <details className="text-[13px]">
            <summary className="cursor-pointer text-muted-foreground">What each tier covers</summary>
            <div className="mt-2 grid gap-3 @min-[560px]:grid-cols-3">
              {(Object.keys(TIER_DELIVERABLES) as Array<keyof typeof TIER_DELIVERABLES>).map((t) => (
                <div key={t} className="flex flex-col gap-1">
                  <h3 className="text-xs font-medium">{label(t)}</h3>
                  <Plain items={TIER_DELIVERABLES[t]} empty="" />
                </div>
              ))}
            </div>
            <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              Service packages are the vault&rsquo;s proposed set. <PendingApproval approver={policy.tiers.white_glove_min_annual_value_usd.approver} href="/policy#tiers.white_glove_min_annual_value_usd" />
            </p>
          </details>
        </section>
      )}
      {/* Audit D-05: the summary and the open act lead; the full package is reading, folded while an act waits. */}
      <details open={!actOpen} className="mt-6">
        <summary className="w-fit cursor-pointer rounded-xs text-[13px] font-semibold outline-none select-none focus-visible:outline-2 focus-visible:outline-focus">
          The full package
          <span className="ml-2 font-normal text-muted-foreground">Deadline, gates, attractiveness, feasibility, risk, tier, missing information, track record and audit</span>
        </summary>
        <div className="mt-3 rounded-md border border-border bg-surface px-3">
          <Section n={2} id="s-deadline" title="Deadline and SLA" aside={<PendingApproval approver={sla.approver} href="/policy#decision.decision_sla_hours" />}>
            <p className="text-[13px]">
              {pkg.decision_due_at ? `Decide by ${formatDateTime(pkg.decision_due_at)}` : "No decision date on the package"} · SLA {sla.value} hours · Decision owner:{" "}
              {pkg.required_decision_owner_id && pkg.required_decision_owner_id !== "unassigned" ? who(pkg.required_decision_owner_id) : "not assigned"}
            </p>
            <Quiet>{slaConsequence({ due: pkg.decision_due_at, deadline: rfp.submission_deadline, decidedAt: final?.decided_at ?? null, now: new Date(), fmt: day })}</Quiet>
            {auth && (
              <p className="flex flex-wrap items-center gap-2 text-[13px]">
                Pre-decision work: <Recorded value={`${auth.effort_cap_hours} hours`} by={who(auth.authorized_by)} />
                <span className="text-muted-foreground">
                  {formatDateTime(auth.authorized_at)} · {lower(auth.status)}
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
              <Link href={`/rfps/${rfp_id}/requirements?filter=gates`} className="text-xs text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                {gateCount} gates
              </Link>
            }
          >
            {gate.classification && (
              <p className="flex flex-wrap items-center gap-2 text-[13px]">
                Across the gates: <GovernanceChip {...encode("gate_classification", gate.classification)} suggested />
              </p>
            )}
            <Lines lines={gateLines} empty="No candidate blocker and no condition came back. A gate never closes an RFP on its own; a person reads it." />
          </Section>

          <Section n={4} id="s-attractiveness" title="Attractiveness" ev={firstCite(attrLines)} aside={<>{attr.level && <Tag>{label(attr.level)}</Tag>}{score("attractiveness")}</>}>
            <Lines lines={attrLines} empty="No factors came back. That isn't the same as no factors." />
          </Section>

          <Section
            n={5}
            id="s-feasibility"
            title="Delivery feasibility"
            ev={firstCite(feasLines)}
            aside={
              <>
                {feas.level && <Tag>{label(feas.level)}</Tag>}
                {score("delivery_feasibility")}
                {typeof feas.days_remaining === "number" && <span className="text-xs text-muted-foreground">{feas.days_remaining} days to the deadline</span>}
              </>
            }
          >
            <Lines lines={feasLines} empty="No factors came back. That isn't the same as feasible." />
          </Section>

          <Section n={6} id="s-risk" title="Risk" ev={firstCite(riskLines)} aside={risk.level && <Tag>{label(risk.level)}</Tag>}>
            <Lines lines={riskLines} empty="No factors came back. That isn't the same as no risk." />
            <ContractTermsList rfpId={rfp_id} terms={terms} />
          </Section>

          <Section n={7} id="s-tier" title="Support tier" ev={tierRec ? `run:${tierRec.ai_run_id}` : undefined}>
            {tierRec ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-[13px]">
                  Suggested tier: <Suggested value={tierRec.recommendation.recommended_tier} />
                  <ConfidenceMeter value={tierRec.recommendation.confidence} />
                </p>
                <Quiet className="text-foreground">{tierRec.recommendation.rationale}</Quiet>
                {tierRec.recommendation.capacity_impact && <Quiet>Capacity: {tierRec.recommendation.capacity_impact}</Quiet>}
              </>
            ) : (
              <p className="flex flex-wrap items-center gap-2 text-[13px]">
                From the package: <Suggested value={pkg.recommended_support_tier} />
              </p>
            )}
            {tiers.map((t) => (
              <div key={t.support_tier_assignment_id} className="flex flex-col gap-1 text-[13px]">
                <p className="flex flex-wrap items-center gap-2">
                  Assigned: <Recorded value={t.assigned_tier} by={who(t.assigned_by)} />
                  <span className="text-muted-foreground">{formatDateTime(t.assigned_at)}</span>
                  {t.override_flag && <Tag>Override</Tag>}
                </p>
                {t.override_flag && <Quiet>The suggestion was {lower(t.recommended_tier)}. {t.override_reason}</Quiet>}
                {t.deliverables.length > 0 && (
                  <details>
                    <summary className="cursor-pointer text-muted-foreground">What this tier covers ({t.deliverables.length})</summary>
                    <div className="mt-1.5">
                      <Plain items={t.deliverables} empty="" />
                    </div>
                  </details>
                )}
              </div>
            ))}
            {!tierRec && tiers.length === 0 && canAssignTier && (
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
          </Section>

          <Section n={8} id="s-missing" title="Missing information and assumptions">
            <div className="grid gap-3 @min-[560px]:grid-cols-2">
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">Missing information</h3>
                <Plain items={pkg.missing_information} empty="Nothing was flagged as missing." />
              </div>
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-muted-foreground">Assumptions this rests on</h3>
                <Plain items={pkg.material_assumptions} empty="No assumptions were declared." />
              </div>
            </div>
          </Section>

          <Section n={9} id="s-track-record" title="Track record">
            <TrackRecordList record={record} lineOfBusiness={lob} lessons={lessons} />
          </Section>

          <Section n={10} id="s-audit" title="Evidence and audit" ev={runEv}>
            <ul className="flex flex-col gap-1 text-[13px]">
              {runs.map((r) => (
                <li key={r.id}>
                  <Link href={`?ev=run:${r.id}`} scroll={false} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                    {TASK_WORDS[r.task_id] ?? r.task_id} run
                  </Link>
                  <span className="text-muted-foreground">
                    {" "}
                    · {r.tier} tier · {formatDateTime(r.generated_at)}
                  </span>
                </li>
              ))}
              {events.map((e) => (
                <li key={e.sequence}>
                  <Link href={`?ev=event:${e.sequence}`} scroll={false} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
                    {EVENT_WORDS[e.event_type] ?? label(e.event_type)}
                  </Link>
                  <span className="text-muted-foreground">
                    {" "}
                    · {e.actor_type === "user" ? who(e.actor_id) : "System"} · {formatDateTime(e.event_at)}
                  </span>
                </li>
              ))}
              {runs.length === 0 && events.length === 0 && <li className="text-muted-foreground">No runs or events recorded for this decision yet.</li>}
            </ul>
          </Section>
        </div>

        <section aria-labelledby="whatif-h" className="mt-6 flex flex-col gap-2">
          <h2 id="whatif-h" className="text-[13px] font-semibold">
            What-if weights. Nothing is saved and no model runs.
          </h2>
          <WeightSliders scores={scores} initialWeights={{ ...policy.decision.dimension_weights.value }} judgeAdapter={v.judgeAdapter} systemRecommendation={pkg.recommended_decision} />
        </section>
      </details>
    </div>
  );
}
