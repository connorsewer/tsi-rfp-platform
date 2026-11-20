import { labelInSentence } from "@/lib/rfp/state-words";
import { and, asc, eq } from "drizzle-orm";
import { ConfirmTierPlanForm } from "@/components/decide/confirm-tier-plan-form";
import { FirstDraftsNote } from "@/components/decide/first-drafts-note";
import { DecisionForm } from "@/components/decide/decision-form";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { AuthorizationForm, ReceiptForm, SignOffFinalQaForm, StartFinalQaForm } from "@/components/submission/forms";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { AfterAct } from "@/components/tsi/human-act";
import { ApproveDispatch, RecordAnswer } from "@/components/write/sme-questions";
import { submitBidDecision } from "@/app/rfps/[rfp_id]/decision/actions";
import { submitTierAndPlan, undoTierAndPlan } from "@/app/rfps/[rfp_id]/plan/actions";
import { approveQuestionDispatch, recordQuestionAnswer } from "@/app/rfps/[rfp_id]/review/actions";
import { submitAuthorization, submitReceipt, submitSignOffFinalQa, submitStartFinalQa } from "@/app/rfps/[rfp_id]/submission/actions";
import { NEXT_ACTION } from "@/lib/decide/decision";
import { decisionView, factorLines } from "@/lib/decide/decision-view";
import { planFor, planTier } from "@/lib/decide/plan";
import { kickoffAnswers } from "@/lib/decide/kickoff";
import { latestStepJob } from "@/lib/chain/steps";
import { isJobLive } from "@/lib/extract/jobs";
import type { Db } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { encodeFlag, plainDetail } from "@/components/tsi/governance-map";
import { readableCitations } from "@/components/write/citations";
import { finalQaStatus } from "@/lib/export/final-qa";
import { blocksSubmission, latestAuthorization, packageChecksum, submissionChecklist } from "@/lib/export/submission";
import { sourceChanges } from "@/lib/library/source-changes";
import { documentsToRenew } from "@/lib/library/artifact-match";
import { smeView } from "@/lib/review/sme-view";
import type { Act, ActKind } from "@/lib/today/acts";
import { CopyText } from "./copy-text";
import { DetailScroll } from "./act-parts";
import { RichBlocks } from "@/components/tsi/rich-text";
import { TextLink } from "@/components/tsi/text-link";
import { ReqLabel } from "@/components/tsi/req-label";
import { rowsAsWords } from "@/lib/text/rich";

/**
 * The acts whose form already exists on a stage page and finishes the act in one submit.
 * Today renders that same form, with the same action, under the act's evidence; AfterAct
 * moves the queue to the next act once it records. Nothing here writes on its own.
 */
const STAGE_FORM_KINDS: ReadonlySet<ActKind> = new Set([
  "record_decision",
  "assign_tier",
  "approve_plan",
  "approve_dispatch",
  "waiting_sme",
  "start_final_qa",
  "sign_off_final_qa",
  "authorize_submission",
  "record_receipt",
]);

const H3 = "text-table font-semibold";

function Lines({ title, lines }: { title: string; lines: Array<{ kind: string; text: string }> }) {
  if (lines.length === 0) return null;
  const shown = lines.slice(0, 4);
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-meta font-semibold text-muted-foreground">{title}</h4>
      <ul className="flex list-disc flex-col gap-0.5 pl-4 text-table marker:text-tertiary">
        {shown.map((l, i) => (
          <li key={i} className="text-pretty">
            {l.text}
          </li>
        ))}
      </ul>
      {lines.length > shown.length && <p className="text-meta text-muted-foreground">and {lines.length - shown.length} more in the package</p>}
    </div>
  );
}

function Context({ children }: { children: React.ReactNode }) {
  return <div className="mt-5 flex flex-col gap-3">{children}</div>;
}

function body(db: Db, act: Act, actor: string, actorId: string): React.ReactNode {
  const rfpId = act.rfpId!;
  const objectId = act.id.slice(act.id.indexOf(":") + 1);

  switch (act.kind) {
    case "record_decision": {
      const v = decisionView(db, rfpId);
      const pkg = v?.pkg;
      if (!v || !pkg) return null;
      const s = (x: unknown) => (x ?? {}) as Record<string, unknown>;
      const gate = s(pkg.gate_summary);
      const attr = s(pkg.attractiveness_summary);
      const risk = s(pkg.risk_summary);
      return (
        <Context>
          <p className="flex flex-wrap items-center gap-2 text-table">
            System recommendation: <GovernanceChip family="neutral" icon="circle-dashed" label={label(pkg.recommended_decision)} suggested />
            <ConfidenceMeter value={pkg.recommendation_confidence} />
            <span className="text-muted-foreground">Suggested tier: {labelInSentence(pkg.recommended_support_tier)}</span>
          </p>
          {pkg.executive_summary && <p className="font-reading text-reading text-pretty">{pkg.executive_summary}</p>}
          <div className="grid gap-3 @xl:grid-cols-2">
            <Lines title="Blockers and conditions" lines={[...factorLines("Possible blocker", gate.blockers), ...factorLines("Condition", gate.conditions)]} />
            <Lines title="For it" lines={factorLines("Factor", attr.positive_factors)} />
            <Lines title="Against it" lines={[...factorLines("Concern", attr.concerns), ...factorLines("Risk", risk.risks)]} />
          </div>
          <section aria-label="Record pursue decision" className="border-t border-border pt-4">
            <DecisionForm
              rfpId={rfpId}
              actorId={actorId}
              actorName={actor}
              systemRecommendation={pkg.recommended_decision}
              decisionPackageId={pkg.decision_package_id}
              executives={v.roster.map((p) => ({ id: p.id, name: p.name, title: p.title }))}
              nextActions={NEXT_ACTION}
              submit={submitBidDecision}
            />
          </section>
        </Context>
      );
    }

    // One act, the same form as Plan & assign, with or without a suggestion or milestones (D-545). While the plan is drafted, the act opens the page.
    case "assign_tier":
    case "approve_plan": {
      const v = decisionView(db, rfpId);
      const suggested = v?.tierRec?.recommendation.recommended_tier ?? v?.pkg?.recommended_support_tier;
      const { milestones } = planFor(db, rfpId);
      if (!v || isJobLive(latestStepJob(db, rfpId, "plan"))) return null;
      const tier = v.rfp.lifecycle_state === "tier_assigned" ? v.rfp.support_tier : null;
      return (
        <Context>
          {milestones.length > 0 && (
            <>
              <h3 className={H3}>Milestones</h3>
              <ol className="flex flex-col divide-y divide-border rounded-sm border border-border text-table">
                {milestones.map((m) => (
                  <li key={m.milestone_id} className="flex items-baseline gap-3 px-3 py-1.5">
                    <span className="min-w-0 flex-1 text-pretty">{m.title}</span>
                    <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{formatDateTime(m.planned_at)}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
          <div className={milestones.length > 0 ? "border-t border-border pt-4" : undefined}>
            <ConfirmTierPlanForm
              rfpId={rfpId}
              actorName={actor}
              recommendedTier={suggested ?? null}
              plannedTier={planTier(db, rfpId) ?? tier}
              assignedTier={tier}
              held={!!kickoffAnswers(db, rfpId)}
              submit={submitTierAndPlan}
              undo={undoTierAndPlan}
              firstDrafts={<FirstDraftsNote db={db} rfpId={rfpId} />}
            />
          </div>
        </Context>
      );
    }

    case "approve_dispatch":
    case "waiting_sme": {
      const row = smeView(db, rfpId).find((r) => r.id === objectId);
      if (!row) return null;
      return (
        <Context>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline gap-2">
              <h3 className={H3}>{row.subject}</h3>
              <CopyText text={`${row.subject}\n\n${row.body}`} className="ml-auto" />
            </div>
            <p className="text-meta text-muted-foreground">
              To {row.person ? `${row.person.name}${row.person.department ? `, ${row.person.department}` : ""}` : "nobody is listed for this subject area"}
              {row.requirement_label && <> · about <ReqLabel>{row.requirement_label}</ReqLabel></>}
              {row.due_at ? ` · due ${formatDateTime(row.due_at)}` : ""}
            </p>
            <p className="rounded-sm border border-border bg-surface px-3 py-2 text-table whitespace-pre-line text-pretty">{row.body}</p>
          </div>
          <div className="border-t border-border pt-4">
            {act.kind === "approve_dispatch" ? (
              <ApproveDispatch rfpId={rfpId} row={row} actorName={actor} approve={approveQuestionDispatch} />
            ) : (
              <RecordAnswer rfpId={rfpId} row={row} actorName={actor} record={recordQuestionAnswer} />
            )}
          </div>
        </Context>
      );
    }

    case "start_final_qa": {
      const qa = finalQaStatus(db, rfpId);
      if (qa.state !== "ready") return null;
      return (
        <Context>
          <StartFinalQaForm rfpId={rfpId} actorName={actor} questions={qa.questions} submit={submitStartFinalQa} />
        </Context>
      );
    }

    case "sign_off_final_qa":
      return (
        <Context>
          <SignOffFinalQaForm rfpId={rfpId} actorName={actor} submit={submitSignOffFinalQa} />
        </Context>
      );

    case "authorize_submission": {
      const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get();
      const unmet = submissionChecklist(db, rfpId).filter(blocksSubmission);
      const { checksum, contents } = packageChecksum(db, rfpId);
      return (
        <Context>
          <AuthorizationForm
            rfpId={rfpId}
            actorName={actor}
            methods={E.SUBMISSION_METHOD}
            suggestedMethod={rfp?.submission_method[0]}
            unmet={unmet}
            checksum={checksum}
            files={contents.map((c) => ({ name: c.name, exportedAt: c.exported_at ? formatDateTime(c.exported_at) : null }))}
            submit={submitAuthorization}
          />
        </Context>
      );
    }

    case "record_receipt":
      return (
        <Context>
          <ReceiptForm
            rfpId={rfpId}
            actorName={actor}
            methods={E.SUBMISSION_METHOD}
            confirmationTypes={E.CONFIRMATION_TYPE}
            authorizedMethod={latestAuthorization(db, rfpId)?.submission_method}
            submit={submitReceipt}
          />
        </Context>
      );

    default:
      return null;
  }
}

/** What the Undo toast says once a stage form on Today records (D-100). */
const RECORDED: Partial<Record<ActKind, string>> = {
  record_decision: "Bid decision recorded",
  assign_tier: "Tier and plan confirmed",
  approve_plan: "Tier and plan confirmed",
  approve_dispatch: "Question approved",
  waiting_sme: "Answer recorded",
  start_final_qa: "Final QA started",
  sign_off_final_qa: "Final QA signed off",
  authorize_submission: "Submission authorized",
  record_receipt: "Receipt recorded",
};

/** The act's own stage form under its evidence, or null when the rows behind it are gone. */
export function StageActDetail({ db, act, actor, actorId, nextHref, head }: { db: Db; act: Act; actor: string; actorId: string; nextHref: string; head: React.ReactNode }) {
  if (!act.rfpId || !STAGE_FORM_KINDS.has(act.kind)) return null;
  const content = body(db, act, actor, actorId);
  if (!content) return null;
  return (
    <AfterAct href={nextHref} actId={act.id} object={act.rfpName ?? (act.objectLabel.split(" · ")[0] || undefined)} what={RECORDED[act.kind]}>
      <DetailScroll>
        {head}
        <div data-act-form>{content}</div>
      </DetailScroll>
    </AfterAct>
  );
}

/**
 * What a `link` act is about, read-only, so the person knows what they're opening: the
 * answer and its flags for a recheck, the questions for a drafting assignment. Both acts
 * need their full page (the editor beside the evidence), so nothing records here.
 */
export function LinkPreview({ db, act, actorId }: { db: Db; act: Act; actorId: string }) {
  const objectId = act.id.slice(act.id.indexOf(":") + 1);
  if (act.kind === "renew_documents") {
    const docs = documentsToRenew(db).filter((d) => objectId === "library" || d.owner_id === actorId);
    return (
      <Context>
        <ul className="flex flex-col text-table">
          {docs.map((d) => (
            <li key={d.content_item_id} className="flex items-baseline justify-between gap-3 border-b border-border py-1.5 last:border-0">
              <span className="min-w-0 truncate">{d.title}</span>
              <span className={d.state === "expired" ? "shrink-0 font-semibold text-attention tabular-nums" : "shrink-0 text-muted-foreground tabular-nums"}>
                {d.state === "expired" ? "Expired" : "Expires"} {new Date(`${d.valid_through}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
              </span>
            </li>
          ))}
        </ul>
      </Context>
    );
  }
  if (act.kind === "source_changed") {
    const changes = sourceChanges(db).filter((c) => objectId === "library" || c.owner_id === actorId);
    return (
      <Context>
        <ul className="flex flex-col text-table">
          {changes.map((c) => (
            <li key={c.response_item_id} className="flex items-baseline justify-between gap-3 border-b border-border py-1.5 last:border-0">
              <TextLink href={`/rfps/${c.rfp_id}/drafting?requirement=${c.requirement_id}`} className="min-w-0 truncate">
                {c.label} · {c.rfp_name}
              </TextLink>
              <span className="min-w-0 shrink truncate text-muted-foreground">
                {c.kind === "retired" ? `${c.retired === 1 ? "1 source" : `${c.retired} sources`} archived or replaced` : `${c.title}, version ${c.version}`}
              </span>
            </li>
          ))}
        </ul>
      </Context>
    );
  }
  if (act.kind === "recheck_override") {
    const item = db.select().from(response_items).where(eq(response_items.response_item_id, objectId)).get();
    if (!item) return null;
    const req = db.select({ text: requirements.requirement_text, label: requirements.source_label }).from(requirements).where(eq(requirements.requirement_id, item.requirement_id)).get();
    const flags = item.governance_flags.filter((f) => f.verdict !== "green");
    return (
      <Context>
        {req?.text && <p className="text-table text-pretty text-muted-foreground">{rowsAsWords(req.text)}</p>}
        <div className="max-h-80 overflow-y-auto rounded-sm border border-border bg-surface px-3 py-2 font-reading text-reading text-pretty">
          <RichBlocks text={readableCitations(item.response_text)} blockClassName="mb-3 last:mb-0" />
        </div>
        {flags.length > 0 && (
          <ul className="flex flex-col gap-1.5 text-table">
            {flags.map((f, i) => {
              const e = encodeFlag(f);
              return (
                <li key={i} className="flex flex-wrap items-baseline gap-2">
                  <GovernanceChip family={e.family} label={e.label} icon={e.icon} />
                  <span className="min-w-0 flex-1 text-pretty">{f.kind === "trust_status" ? f.claim_text : f.detail ? plainDetail(f.detail) : f.claim_text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Context>
    );
  }
  if (act.kind === "draft_assigned" && act.rfpId) {
    const mine = db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, act.rfpId), eq(requirements.kind, "question"), eq(requirements.proposed_domain_owner_id, actorId)))
      .orderBy(asc(requirements.ordinal))
      .all();
    const drafted = new Set(
      db
        .select({ req: response_items.requirement_id, status: response_items.status })
        .from(response_items)
        .where(eq(response_items.rfp_id, act.rfpId))
        .all()
        .filter((r) => r.status !== "not_started")
        .map((r) => r.req),
    );
    const open = mine.filter((q) => !drafted.has(q.id));
    if (open.length === 0) return null;
    return (
      <Context>
        <ol className="flex flex-col divide-y divide-border rounded-sm border border-border text-table">
          {open.map((q) => (
            <li key={q.id} className="flex gap-3 px-3 py-2">
              <span className="w-12 shrink-0 tabular-nums">{q.label ?? `#${q.ordinal + 1}`}</span>
              <span className="min-w-0 flex-1 text-pretty">{q.text}</span>
            </li>
          ))}
        </ol>
      </Context>
    );
  }
  return null;
}
