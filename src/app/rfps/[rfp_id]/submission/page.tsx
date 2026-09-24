import { eq } from "drizzle-orm";
import { Check, Minus, X } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { AuthorizationForm, NoArtifactsForm, OutcomeForm, ReceiptForm, ResolveMismatchForm, SignOffFinalQaForm, StartFinalQaForm } from "@/components/submission/forms";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { SectionKeys } from "@/components/tsi/section-keys";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { finalQaStatus } from "@/lib/export/final-qa";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { ComplianceMatrix } from "@/components/submission/compliance-matrix";
import { lastEvent } from "@/lib/export/paths";
import { cn } from "@/lib/utils";
import { latestAuthorization, latestOutcome, latestReceipt, mismatchResolution, packageChecksum, submissionChecklist } from "@/lib/export/submission";
import { actorName } from "@/lib/shell/people";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { confirmInstructionAction, submitAuthorization, submitMismatchResolution, submitNoArtifacts, submitOutcome, submitReceipt, submitSignOffFinalQa, submitStartFinalQa } from "./actions";

export const metadata = { title: "Checklist · TSI RFX" };
export const dynamic = "force-dynamic";

const DT = "text-xs text-muted-foreground";

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={DT}>{k}</dt>
          <dd className="min-w-0 text-pretty">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A later act stays openable before the earlier record exists (submit.md Layout). */
function Later({ open, summary, children }: { open: boolean; summary: string; children: React.ReactNode }) {
  return (
    <details open={open} className="group/later">
      <summary className="cursor-pointer text-[13px] text-link underline decoration-link/40 underline-offset-2 select-none group-open/later:mb-3 hover:decoration-link">{summary}</summary>
      {children}
    </details>
  );
}

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Checklist: readiness, then the three human
 * acts around submission in order. Stays at /submission until the Wave 2 route move.
 * This app never submits (rule 8).
 */
export default async function ChecklistPage({ params }: PageProps<"/rfps/[rfp_id]/submission">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(DEMO_ACTOR_ID);

  const checklist = submissionChecklist(db, rfp_id);
  const matrix = complianceMatrix(db, rfp_id);
  const qa = finalQaStatus(db, rfp_id);
  const unmet = checklist.filter((i) => i.blocking && !i.ok);
  const authorization = latestAuthorization(db, rfp_id);
  const receipt = latestReceipt(db, rfp_id);
  const outcome = latestOutcome(db, rfp_id);
  const resolution = outcome?.reconciliation_status === "mismatch" ? mismatchResolution(db, outcome.outcome_record_id) : undefined;
  const { checksum, files } = packageChecksum(db, rfp_id);
  const ev = (type: E.WorkflowEventType) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };
  const fileNames = files.map((f) => f.split("/").pop()!);

  return (
    <div className="@container flex max-w-[68ch] flex-col gap-3">
      <SectionKeys
        acts={[
          ...(qa.state === "ready" || qa.state === "in_qa" ? [{ key: "q", label: qa.state === "ready" ? "Start final QA" : "Sign off final QA", target: "#final-qa-form" }] : []),
          { key: "a", label: "Authorize the submission", target: "#authorize-form" },
        ]}
      />
      <p className="text-[13px] text-pretty">
        <span className="font-medium">Before you submit:</span>{" "}
        {unmet.length === 0 ? "every blocking item is met" : `${unmet.length} blocking ${unmet.length === 1 ? "item" : "items"} not met`}{" "}
        <span className="text-muted-foreground">({checklist.length} checks). This app never submits; a person does, and this is the record of it.</span>
      </p>

      <div className="rounded-md border border-border bg-surface px-3">
        <Section n={1} id="s-ready" title="Readiness">
          <ul className="flex flex-col">
            {checklist.map((item) => (
              <li key={item.key} className="grid grid-cols-[6.75rem_minmax(0,1fr)] items-baseline gap-x-3 border-t border-border py-1.5 text-[13px] first:border-t-0">
                <span>
                  <span className={cn("inline-flex h-5 items-center gap-1 rounded-full bg-gray-100 px-[7px] text-xs font-medium whitespace-nowrap", item.ok ? "text-gray-900" : "text-gray-700")}>
                    {item.ok ? <Check aria-hidden className="size-3" /> : item.blocking && !item.unchecked ? <X aria-hidden className="size-3" /> : <Minus aria-hidden className="size-3" />}
                    {item.ok ? "Met" : item.unchecked ? "Not checked" : item.blocking ? "Not met" : "Not yet"}
                  </span>
                </span>
                <span className="min-w-0">
                  <span className="font-medium">{item.label}</span>
                  {item.blocking && !item.ok && <Tag className="ml-2 align-[1px]">Blocking</Tag>}
                  <span className="block text-pretty text-muted-foreground">
                    {item.key === "authorization" && authorization
                      ? `Authorized by ${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}.`
                      : item.key === "final_qa" && qa.state === "signed_off"
                        ? `Signed off by ${who(qa.signed_off_by)}, ${formatDateTime(qa.signed_off_at)}.`
                        : item.key === "final_qa" && qa.state === "in_qa"
                          ? `${qa.started_by ? `Started by ${who(qa.started_by)}. ` : ""}It needs a sign-off.`
                          : item.key === "receipt" && receipt
                        ? `${label(receipt.confirmation_type)} captured by ${who(receipt.submitted_by)}.`
                        : item.confirmed
                          ? `${who(item.confirmed.by)} checked the solicitation on ${formatDateTime(item.confirmed.at)}: none are required.${item.confirmed.note ? ` “${item.confirmed.note}”` : ""}`
                          : item.detail}
                  </span>
                  {item.key === "required_artifacts" && item.unchecked && <NoArtifactsForm rfpId={rfp_id} actorName={me} submit={submitNoArtifacts} />}
                </span>
              </li>
            ))}
          </ul>
          <ComplianceMatrix rfpId={rfp_id} rows={matrix.rows} met={matrix.met} downloadHref={`/rfps/${rfp_id}/submission/matrix`} confirm={confirmInstructionAction} />
          {checklist.find((i) => i.key === "package_files" && !i.ok) && (
            <Quiet>
              Export the files first on{" "}
              <Link href={`/rfps/${rfp_id}/export`} className="text-link underline underline-offset-2">
                Submit › Export
              </Link>
              , so the authorization covers them.
            </Quiet>
          )}
        </Section>

        <Section
          n={2}
          id="s-final-qa"
          title="Final QA"
          ev={ev(qa.state === "signed_off" ? "final_qa.signed_off" : "final_qa.started")}
          aside={qa.state === "signed_off" ? <StatePill done>Signed off</StatePill> : qa.state === "in_qa" ? <StatePill mine>In final QA</StatePill> : null}
        >
          {qa.state === "not_ready" && (
            <Quiet>
              {qa.reason}
              {qa.unapproved > 0 && (
                <>
                  {" "}
                  Final QA starts when every question is approved on{" "}
                  <Link href={`/rfps/${rfp_id}/drafting?filter=review`} className="text-link underline underline-offset-2">
                    Write › Answers
                  </Link>
                  .
                </>
              )}
            </Quiet>
          )}
          {qa.state === "ready" && <StartFinalQaForm rfpId={rfp_id} actorName={me} questions={qa.questions} submit={submitStartFinalQa} />}
          {(qa.state === "in_qa" || qa.state === "signed_off") && (
            <Facts
              rows={[
                ["Started by", qa.started_by ? `${who(qa.started_by)}${qa.started_at ? `, ${formatDateTime(qa.started_at)}` : ""}` : "Not recorded"],
                ...(qa.state === "signed_off"
                  ? ([
                      ["Signed off by", `${who(qa.signed_off_by)}, ${formatDateTime(qa.signed_off_at)}`],
                      ...(qa.note ? ([["What was checked", qa.note]] as Array<[string, string]>) : []),
                    ] as Array<[string, string]>)
                  : []),
              ]}
            />
          )}
          {qa.state === "in_qa" && <SignOffFinalQaForm rfpId={rfp_id} actorName={me} submit={submitSignOffFinalQa} />}
        </Section>

        <Section n={3} id="s-authorize" title="Authorize the submission" ev={ev("submission.authorized")} aside={authorization ? <StatePill done>Authorized</StatePill> : null}>
          {authorization && (
            <Facts
              rows={[
                ["Authorized by", `${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}`],
                ["Method", label(authorization.submission_method)],
                ["Package", authorization.package_version],
                ["Checksum", <span key="c" className="font-mono text-xs break-all">{authorization.package_checksum}</span>],
                ...(authorization.conditions.length ? ([["Conditions", authorization.conditions.join(" · ")]] as Array<[string, string]>) : []),
              ]}
            />
          )}
          {authorization ? (
            <Later open={false} summary="Authorize again (a new record; this one is kept)">
              <AuthorizationForm rfpId={rfp_id} actorName={me} methods={E.SUBMISSION_METHOD} suggestedMethod={rfp.submission_method[0]} unmet={unmet} checksum={checksum} files={fileNames} submit={submitAuthorization} />
            </Later>
          ) : (
            <AuthorizationForm rfpId={rfp_id} actorName={me} methods={E.SUBMISSION_METHOD} suggestedMethod={rfp.submission_method[0]} unmet={unmet} checksum={checksum} files={fileNames} submit={submitAuthorization} />
          )}
        </Section>

        <Section n={4} id="s-receipt" title="Record the receipt" ev={ev("submission.receipt_recorded")} aside={receipt ? <StatePill done>{label(receipt.delivery_status)}</StatePill> : null}>
          {receipt && (
            <Facts
              rows={[
                ["Submitted by", `${who(receipt.submitted_by)}, ${formatDateTime(receipt.submitted_at)}`],
                ["Method", label(receipt.submission_method)],
                ["Confirmation", `${label(receipt.confirmation_type)}${receipt.confirmation_identifier ? ` · ${receipt.confirmation_identifier}` : ""}`],
                ...(receipt.evidence_references.length ? ([["Evidence", receipt.evidence_references.join(", ")]] as Array<[string, string]>) : []),
              ]}
            />
          )}
          {!authorization && !receipt && <Quiet>Opens once the submission is authorized.</Quiet>}
          <Later open={!!authorization && !receipt} summary={receipt ? "Record another receipt" : "Record the receipt"}>
            <ReceiptForm rfpId={rfp_id} actorName={me} methods={E.SUBMISSION_METHOD} confirmationTypes={E.CONFIRMATION_TYPE} authorizedMethod={authorization?.submission_method} submit={submitReceipt} />
          </Later>
        </Section>

        <Section
          n={5}
          id="s-outcome"
          title="Record the outcome"
          ev={ev("outcome.recorded")}
          aside={
            outcome ? (
              outcome.reconciliation_status === "aligned" ? (
                <GovernanceChip family="supports" label="Zoho and this record agree" />
              ) : outcome.reconciliation_status === "mismatch" ? (
                <GovernanceChip family="contradicts" label="Zoho and this record disagree" />
              ) : (
                <GovernanceChip family="unverified" label="Waiting on Zoho's disposition" />
              )
            ) : null
          }
        >
          {outcome && (
            <Facts
              rows={[
                ["Final outcome", label(outcome.final_outcome)],
                ["Zoho disposition", outcome.deal_status ?? "Not recorded"],
                ...(outcome.rfp_disposition ? ([["RFP disposition", outcome.rfp_disposition]] as Array<[string, string]>) : []),
                ["Confirmed by", outcome.confirmed_by ? `${who(outcome.confirmed_by)}${outcome.confirmed_at ? `, ${formatDateTime(outcome.confirmed_at)}` : ""}` : "Nobody yet"],
                ...(outcome.outcome_reason ? ([["Why", outcome.outcome_reason]] as Array<[string, string]>) : []),
              ]}
            />
          )}
          {resolution && <Quiet>Mismatch resolved by {who(resolution.actor_id)}. Both sources stay on the record.</Quiet>}
          {outcome?.reconciliation_status === "mismatch" && !resolution && (
            <ResolveMismatchForm rfpId={rfp_id} actorName={me} dealStatus={outcome.deal_status} disposition={outcome.rfp_disposition ?? label(outcome.final_outcome)} outcomes={E.FINAL_OUTCOME} submit={submitMismatchResolution} />
          )}
          {!receipt && !outcome && <Quiet>Opens once a receipt is on the record. Record it at award.</Quiet>}
          <Later open={!!receipt && !outcome} summary={outcome ? "Record the outcome again" : "Record the outcome"}>
            <OutcomeForm rfpId={rfp_id} actorName={me} outcomes={E.FINAL_OUTCOME} submit={submitOutcome} />
          </Later>
        </Section>
      </div>
    </div>
  );
}
