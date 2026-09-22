import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { GovernanceChip, PendingApprovalChip, StateChip, type Verdict } from "@/components/rfp/chips";
import { label } from "@/components/rfp/labels";
import { formatDateTime, dueInLabel } from "@/components/rfp/dates";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { ActionButton } from "@/components/decide/action-button";
import { DecisionForm } from "@/components/decide/decision-form";
import { PreDecisionForm } from "@/components/decide/predecision-form";
import { TierForm } from "@/components/decide/tier-form";
import { WeightSliders } from "@/components/decide/weight-sliders";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { policy } from "@/config/policy";
import { latestPackage, packageJudgeAdapter } from "@/lib/decide/context";
import { decisionHistory } from "@/lib/decide/decision";
import { latestAuthorization } from "@/lib/decide/predecision";
import { latestTierRecommendation, tierHistory, TIER_DELIVERABLES } from "@/lib/decide/tier";
import type { DimensionName } from "@/lib/decide/rank";
import { runDecisionPackage, runTierRecommendation, submitBidDecision, submitPreDecisionAuthorization, submitTierAssignment } from "./actions";

export const metadata = { title: "Decision · TSI RFX platform" };
export const dynamic = "force-dynamic";

const LABEL = "text-xs font-semibold uppercase text-muted-foreground";

/** Four dimensions, four verdicts. The page never collapses them into one score. */
const GATE_VERDICT: Record<string, Verdict> = { pass_candidate: "green", likely_pass_candidate: "green", unresolved: "amber", likely_fail_candidate: "red", fail_candidate: "blocked" };
const LEVEL_VERDICT: Record<string, Verdict> = {
  high: "green", moderate: "amber", low: "red", critical: "green", unknown: "amber",
  feasible: "green", feasible_with_conditions: "amber", at_risk: "red", not_feasible: "blocked",
};
const RISK_VERDICT: Record<string, Verdict> = { low: "green", moderate: "amber", high: "red", critical: "blocked", unknown: "amber" };

interface Factor { text: string }
interface GateSummary { classification?: string; blockers?: Factor[]; conditions?: Factor[] }
interface LevelSummary { level?: string; positive_factors?: Factor[]; concerns?: Factor[]; factors?: Factor[]; risks?: Factor[]; days_remaining?: number | null }

export default async function DecisionPage({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = await db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();
  const pkg = latestPackage(db, rfp_id);
  const judgeAdapter = pkg ? packageJudgeAdapter(db, pkg.decision_package_id) : null;
  const decisions = decisionHistory(db, rfp_id);
  const auth = latestAuthorization(db, rfp_id);
  const tiers = tierHistory(db, rfp_id);
  const tierRec = latestTierRecommendation(db, rfp_id);

  const decided = decisions.length > 0;
  const canDecide = rfp.lifecycle_state === "decision_pending" || rfp.lifecycle_state === "work_started_decision_pending";
  const canAuthorize = rfp.lifecycle_state === "decision_pending";
  const canAssignTier = rfp.lifecycle_state === "pursue_approved" || rfp.lifecycle_state === "tier_assigned";

  const gate = (pkg?.gate_summary ?? {}) as GateSummary;
  const attractiveness = (pkg?.attractiveness_summary ?? {}) as LevelSummary;
  const feasibility = (pkg?.delivery_feasibility_summary ?? {}) as LevelSummary;
  const risk = (pkg?.risk_summary ?? {}) as LevelSummary;

  return (
    <>
      <PageHeader
        title="Decision"
        lede="Four dimensions, read separately: eligibility, attractiveness, delivery feasibility and risk. The recommendation is the system's. The decision is a person's, with their name and their reasoning on it."
        actions={
          <ActionButton
            rfpId={rfp_id}
            run={runDecisionPackage}
            label={pkg ? "Generate a new version" : "Generate the decision package"}
            busyLabel="Reading the analysis…"
            variant={pkg ? "outline" : "default"}
            hint={pkg ? `Version ${pkg.version} generated ${formatDateTime(pkg.generated_at)}.` : undefined}
          />
        }
      />

      {!pkg ? (
        <Panel>
          <EmptyState
            title="No decision package yet"
            body="Generate one once extraction has run. It reads the confirmed metadata, the requirement counts and every gate disposition, and returns four separate summaries plus a recommendation — never a single score."
          />
        </Panel>
      ) : (
        <div className="grid gap-5">
          {/* The recommendation, then the four dimensions. */}
          <Panel className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-6">
              <div className="min-w-0">
                <p className={LABEL}>The system recommends</p>
                <p className="mt-1 text-3xl font-semibold">{label(pkg.recommended_decision)}</p>
                <p className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                  <ConfidenceBand value={pkg.recommendation_confidence} name="Recommendation confidence" />
                  <span>Version {pkg.version}</span>
                  <span>·</span>
                  <span>Suggested tier {label(pkg.recommended_support_tier)}</span>
                </p>
              </div>
              <dl className="grid gap-1 text-sm">
                <div className="flex gap-2">
                  <dt className="text-muted-foreground">Decision owner</dt>
                  <dd className="font-semibold">{pkg.required_decision_owner_id === "unassigned" ? "Unassigned" : pkg.required_decision_owner_id}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-foreground">Decision due</dt>
                  <dd className="font-semibold">{formatDateTime(pkg.decision_due_at)}</dd>
                </div>
                <div className="flex items-center gap-2">
                  <dt className="text-muted-foreground">SLA</dt>
                  <dd className="flex items-center gap-2">
                    <span className="tabular-nums">{policy.decision.decision_sla_hours.value} hours</span>
                    <PendingApprovalChip />
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-foreground">RFP state</dt>
                  <dd><StateChip state={rfp.lifecycle_state} /></dd>
                </div>
              </dl>
            </div>
            <p className="mt-5 max-w-3xl text-pretty text-[15px] leading-relaxed">{pkg.executive_summary}</p>
          </Panel>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <Dimension
              title="Eligibility"
              verdict={GATE_VERDICT[gate.classification ?? "unresolved"] ?? "amber"}
              verdictLabel={label(gate.classification)}
              score={pkg.dimension_scores.eligibility}
              lines={[
                ...(gate.blockers ?? []).map((b) => ({ tone: "blocker" as const, text: b.text })),
                ...(gate.conditions ?? []).map((c) => ({ tone: "condition" as const, text: c.text })),
              ]}
              empty="No blocker and no condition came back. A gate never closes an RFP on its own — a person reads it."
            />
            <Dimension
              title="Attractiveness"
              verdict={LEVEL_VERDICT[attractiveness.level ?? "unknown"] ?? "amber"}
              verdictLabel={label(attractiveness.level)}
              score={pkg.dimension_scores.attractiveness}
              lines={[
                ...(attractiveness.positive_factors ?? []).map((f) => ({ tone: "positive" as const, text: f.text })),
                ...(attractiveness.concerns ?? []).map((f) => ({ tone: "condition" as const, text: f.text })),
              ]}
              empty="No factors came back on either side."
            />
            <Dimension
              title="Delivery feasibility"
              verdict={LEVEL_VERDICT[feasibility.level ?? "unknown"] ?? "amber"}
              verdictLabel={label(feasibility.level)}
              score={pkg.dimension_scores.delivery_feasibility}
              note={feasibility.days_remaining === null || feasibility.days_remaining === undefined ? dueInLabel(rfp.submission_deadline) : `${feasibility.days_remaining} days to the deadline`}
              lines={(feasibility.factors ?? []).map((f) => ({ tone: "positive" as const, text: f.text }))}
              empty="No feasibility factors came back."
            />
            <Dimension
              title="Risk"
              verdict={RISK_VERDICT[risk.level ?? "unknown"] ?? "amber"}
              verdictLabel={label(risk.level)}
              lines={(risk.risks ?? []).map((r) => ({ tone: "blocker" as const, text: r.text }))}
              empty="No risks came back. That is not the same as no risk."
            />
          </div>

          {(pkg.missing_information.length > 0 || pkg.material_assumptions.length > 0) && (
            <div className="grid gap-4 md:grid-cols-2">
              <Panel className="p-5">
                <h2 className={LABEL}>Missing information</h2>
                <List items={pkg.missing_information} empty="Nothing was flagged as missing." />
              </Panel>
              <Panel className="p-5">
                <h2 className={LABEL}>Assumptions this rests on</h2>
                <List items={pkg.material_assumptions} empty="No assumptions were declared." />
              </Panel>
            </div>
          )}

          <Panel className="p-6">
            <h2 className="text-base font-semibold">Weighted view</h2>
            <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
              The judge scored the same evidence on each dimension, once. Move a weight to see what the recommendation would be
              if leadership cared about that dimension more. Nothing here is written, and no model runs.
            </p>
            <WeightSliders
              scores={pkg.dimension_scores as Partial<Record<DimensionName, number>>}
              initialWeights={{ ...policy.decision.dimension_weights.value }}
              judgeAdapter={judgeAdapter}
              systemRecommendation={pkg.recommended_decision}
            />
          </Panel>

          {/* The job itself. */}
          <Panel className="p-6">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Record the pursue decision</h2>
                <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                  Always a person (BR-002). The recommendation is kept next to whatever you choose, so an override stays legible
                  later.
                </p>
              </div>
              {decided && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  Decision state <StateChip state={rfp.decision_state} />
                </p>
              )}
            </div>
            {canDecide ? (
              <DecisionForm
                rfpId={rfp_id}
                actorId={DEMO_ACTOR_ID}
                systemRecommendation={pkg.recommended_decision}
                decisionPackageId={pkg.decision_package_id}
                submit={submitBidDecision}
              />
            ) : (
              <p className="text-pretty text-sm text-muted-foreground">
                This RFP reads <span className="font-semibold">{label(rfp.lifecycle_state).toLowerCase()}</span>, so a decision
                cannot be recorded from here. A decision is recorded only while one is pending.
              </p>
            )}
          </Panel>

          {decisions.length > 0 && (
            <Panel className="p-6">
              <h2 className="text-base font-semibold">Decisions on the record</h2>
              <ul className="mt-4 grid gap-4">
                {decisions.map((d) => (
                  <li key={d.bid_decision_id} className="grid gap-2 border-l border-border pl-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-[15px] font-semibold">{label(d.decision)}</span>
                      {d.override_flag && (
                        <GovernanceChip verdict="amber" explain="The person decided against the system's recommendation. Both are kept.">
                          Override
                        </GovernanceChip>
                      )}
                      <span className="text-sm text-muted-foreground">
                        {d.decision_owner_id} · {label(d.decision_source)} · {formatDateTime(d.decided_at)}
                      </span>
                    </div>
                    <p className="max-w-3xl text-pretty text-sm">{d.rationale}</p>
                    <p className="text-sm text-muted-foreground">
                      The system recommended <span className="font-semibold text-foreground">{label(d.system_recommendation)}</span>.
                      {d.override_reason ? ` Override reason: ${d.override_reason}` : ""}
                    </p>
                    {d.conditions.length > 0 && <List items={d.conditions} empty="" heading="Conditions" />}
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <Panel className="p-6">
            <h2 className="text-base font-semibold">Work before the decision</h2>
            <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
              Allowed, capped and authorized by a person (BR-006). The board keeps showing the decision as pending.
            </p>
            {auth && (
              <dl className="mb-5 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <Pair label="Authorized by" value={auth.authorized_by} />
                <Pair label="Cap" value={`${auth.effort_cap_hours} hours`} />
                <Pair label="Expires" value={formatDateTime(auth.expiration_at)} />
                <Pair label="Status" value={label(auth.status)} />
              </dl>
            )}
            {canAuthorize ? (
              <PreDecisionForm
                rfpId={rfp_id}
                actorId={DEMO_ACTOR_ID}
                defaultCapHours={policy.decision.pre_decision_effort_cap_hours.value}
                capApprover={policy.decision.pre_decision_effort_cap_hours.approver}
                permitted={policy.decision.pre_decision_permitted_task_types.value}
                prohibited={policy.decision.pre_decision_prohibited_task_types.value}
                submit={submitPreDecisionAuthorization}
              />
            ) : (
              <p className="text-pretty text-sm text-muted-foreground">
                {auth
                  ? "The authorization above is the record. A new one is only authorized while the decision is still pending."
                  : "Work is authorized only while a decision is pending. Nothing was authorized for this RFP."}
              </p>
            )}
          </Panel>

          <Panel className="p-6">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Support tier</h2>
                <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                  A separate question from the pursue decision. The model recommends; a person assigns. Service packages are the
                  vault&apos;s proposed set.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <PendingApprovalChip />
                <span className="text-xs text-muted-foreground">Thresholds set by {policy.tiers.white_glove_min_annual_value_usd.approver}</span>
              </div>
            </div>

            {tierRec ? (
              <div className="mb-5 grid gap-2 rounded-lg border border-border bg-muted/40 p-4">
                <p className="flex flex-wrap items-center gap-3 text-sm">
                  <span className={LABEL}>Recommended</span>
                  <span className="text-[15px] font-semibold">{label(tierRec.recommendation.recommended_tier)}</span>
                  <ConfidenceBand value={tierRec.recommendation.confidence} name="Tier confidence" />
                </p>
                <p className="max-w-3xl text-pretty text-sm">{tierRec.recommendation.rationale}</p>
                {tierRec.recommendation.capacity_impact && (
                  <p className="text-sm text-muted-foreground">Capacity: {tierRec.recommendation.capacity_impact}</p>
                )}
              </div>
            ) : tiers.length === 0 ? (
              <div className="mb-5">
                <ActionButton
                  rfpId={rfp_id}
                  run={runTierRecommendation}
                  label="Run the tier recommendation"
                  busyLabel="Weighing the tier…"
                  variant="outline"
                  hint={canAssignTier ? "Reads value, complexity, gates and the deadline." : "Runs once a pursue decision is recorded."}
                />
              </div>
            ) : null}

            {tiers.length > 0 && (
              <div className="mb-5 grid gap-3">
                {tiers.map((t) => (
                  <div key={t.support_tier_assignment_id} className="grid gap-2 border-l border-border pl-4">
                    <p className="flex flex-wrap items-center gap-3">
                      <span className="text-[15px] font-semibold">{label(t.assigned_tier)}</span>
                      {t.override_flag && (
                        <GovernanceChip verdict="amber" explain="Assigned against the recommendation. Both tiers are kept.">
                          Override of {label(t.recommended_tier).toLowerCase()}
                        </GovernanceChip>
                      )}
                      <span className="text-sm text-muted-foreground">
                        {t.assigned_by} · {formatDateTime(t.assigned_at)} · package {t.service_package_version}
                      </span>
                    </p>
                    {t.override_reason && <p className="max-w-3xl text-pretty text-sm">{t.override_reason}</p>}
                    <List items={t.deliverables} empty="No deliverables recorded." heading="What this tier covers" />
                  </div>
                ))}
              </div>
            )}

            {canAssignTier ? (
              <TierForm
                rfpId={rfp_id}
                actorId={DEMO_ACTOR_ID}
                recommendedTier={tierRec?.recommendation.recommended_tier ?? pkg.recommended_support_tier}
                submit={submitTierAssignment}
              />
            ) : (
              <p className="text-pretty text-sm text-muted-foreground">
                A tier is assigned after a pursue decision. {rfp.support_tier ? `This RFP runs at ${label(rfp.support_tier).toLowerCase()}.` : ""}
              </p>
            )}
            {!tiers.length && canAssignTier && (
              <details className="mt-5">
                <summary className="cursor-pointer text-sm font-semibold text-accent-strong underline underline-offset-4">
                  What each tier covers
                </summary>
                <div className="mt-3 grid gap-4 md:grid-cols-3">
                  {(Object.keys(TIER_DELIVERABLES) as Array<keyof typeof TIER_DELIVERABLES>).map((t) => (
                    <div key={t}>
                      <p className="text-sm font-semibold">{label(t)}</p>
                      <List items={TIER_DELIVERABLES[t]} empty="" />
                    </div>
                  ))}
                </div>
              </details>
            )}
          </Panel>
        </div>
      )}
    </>
  );
}

function Dimension({
  title,
  verdict,
  verdictLabel,
  score,
  note,
  lines,
  empty,
}: {
  title: string;
  verdict: Verdict;
  verdictLabel: string;
  score?: number;
  note?: string;
  lines: Array<{ tone: "blocker" | "condition" | "positive"; text: string }>;
  empty: string;
}) {
  return (
    <Panel className="flex flex-col gap-3 p-5">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <GovernanceChip verdict={verdict}>{verdictLabel}</GovernanceChip>
      </div>
      {typeof score === "number" && (
        <p className="text-sm text-muted-foreground">
          Judge score <span className="font-semibold tabular-nums text-foreground">{score.toFixed(2)}</span> of 5
        </p>
      )}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {lines.length === 0 ? (
        <p className="text-pretty text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="grid gap-2">
          {lines.slice(0, 6).map((line, i) => (
            <li key={i} className="text-pretty text-sm">
              <span className={`mr-1.5 font-semibold ${line.tone === "blocker" ? "text-gov-red" : line.tone === "condition" ? "text-gov-amber" : "text-gov-green"}`}>
                {line.tone === "blocker" ? "Blocker" : line.tone === "condition" ? "Condition" : "Factor"}
              </span>
              {line.text}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function List({ items, empty, heading }: { items: string[]; empty: string; heading?: string }) {
  if (items.length === 0) return empty ? <p className="mt-2 text-sm text-muted-foreground">{empty}</p> : null;
  return (
    <>
      {heading && <p className="mt-2 text-xs font-semibold uppercase text-muted-foreground">{heading}</p>}
      <ul className="mt-2 grid gap-1.5">
        {items.map((item, i) => (
          <li key={i} className="text-pretty text-sm">
            {item}
          </li>
        ))}
      </ul>
    </>
  );
}

function Pair({ label: name, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase text-muted-foreground">{name}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
    </div>
  );
}
