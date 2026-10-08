import { eq } from "drizzle-orm";
import Link from "next/link";
import { Check, Circle, Minus } from "lucide-react";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { AuthorizationForm, NoArtifactsForm, ReceiptForm } from "@/components/submission/forms";
import { Meter } from "@/components/tsi/meter";
import { PageFrame } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { buttonVariants } from "@/components/ui/button";
import { RailBlock, StageColumns } from "@/components/rfp/stage-columns";
import { SectionKeys } from "@/components/tsi/section-keys";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { finalQaStatus } from "@/lib/export/final-qa";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { placementState } from "@/lib/export/compliance-suggest";
import { ComplianceMatrix } from "@/components/submission/compliance-matrix";
import { lastEvent } from "@/lib/export/paths";
import { cn } from "@/lib/utils";
import { latestAuthorization, latestOutcome, latestReceipt, packageChecksum, submissionChecklist } from "@/lib/export/submission";
import { actorName } from "@/lib/shell/people";
import { me as signedIn } from "@/lib/shell/me";
import { confirmChecks, setMethodAction } from "../package/actions";
import { StageChecks } from "@/components/package/stage-checks";
import { stageCard } from "@/lib/ingest/stage-checks";
import { confirmInstructionAction, suggestPlacementsAction, submitAuthorization, submitNoArtifacts, submitReceipt } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Checklist · TSI RFX" };
export const dynamic = "force-dynamic";

const DT = "text-meta text-muted-foreground";

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-table">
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
      <summary className="w-fit cursor-pointer rounded-xs text-table text-link underline-offset-2 outline-none select-none group-open/later:mb-3 hover:underline focus-visible:focus-ring">{summary}</summary>
      {children}
    </details>
  );
}

/**
 * docs/ui/pages/submit.md (WO-UI-26). Submit › Checklist: readiness, then the human acts around
 * submission in order, with a rail that holds the verdict, what is on the record and the next act.
 * Audit A5-13: final QA is done on Review › Final QA and the outcome on Debrief; this page links
 * to them. Stays at /submission until the Wave 2 route move.
 * This app never submits (rule 8).
 */
export default async function ChecklistPage({ params }: PageProps<"/rfps/[rfp_id]/submission">) {
  await showViewerTimes();
  const signed = await signedIn();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);

  const checklist = submissionChecklist(db, rfp_id);
  const matrix = complianceMatrix(db, rfp_id);
  const placements = placementState(db, rfp_id);
  const qa = finalQaStatus(db, rfp_id);
  // D-151: each stage's portal checks sit where its act is; the Submit ones under Readiness.
  const submitCard = stageCard(db, rfp_id, "submit");
  const finalQaHref = `/rfps/${rfp_id}/review/final-qa`;
  const debriefHref = `/rfps/${rfp_id}/submission/debrief`;
  const unmet = checklist.filter((i) => i.blocking && !i.ok);
  const authorization = latestAuthorization(db, rfp_id);
  const receipt = latestReceipt(db, rfp_id);
  const outcome = latestOutcome(db, rfp_id);
  const { checksum, files } = packageChecksum(db, rfp_id);
  const ev = (type: E.WorkflowEventType) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };
  const fileNames = files.map((f) => f.split("/").pop()!);

  // Audit 2 RF-13: a check with nothing to check yet reads "Not yet" and stays out of the count.
  const counted = checklist.filter((i) => !i.vacuous);
  const met = counted.filter((i) => i.ok).length;
  const next: { label: string; href: string } | null =
    qa.state === "ready"
      ? { label: "Start final QA", href: finalQaHref }
      : qa.state === "in_qa"
        ? { label: "Sign off final QA", href: finalQaHref }
        : !authorization && unmet.length > 0
          ? { label: `Clear ${unmet.length} blocking ${unmet.length === 1 ? "item" : "items"}`, href: "#s-ready" }
          : !authorization
          ? { label: "Authorize the submission", href: "#s-authorize" }
          : !receipt
            ? { label: "Record receipt", href: "#s-receipt" }
            : !outcome
              ? { label: "Record outcome", href: debriefHref }
              : null;
  const records: Array<[string, string | null]> = [
    ["Final QA", qa.state === "signed_off" ? `Signed off by ${who(qa.signed_off_by)}` : qa.state === "in_qa" ? "In final QA" : null],
    ["Authorized", authorization ? `${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}` : null],
    ["Receipt", receipt ? `${label(receipt.confirmation_type)}, ${formatDateTime(receipt.submitted_at)}` : null],
    ["Outcome", outcome ? label(outcome.final_outcome) : null],
  ];

  const rail = (
    <>
      <RailBlock id="ready-h" label="Before you submit">
        <p className={cn("text-title-sm font-semibold", unmet.length > 0 && "text-foreground")}>
          {unmet.length === 0 ? "Every blocking item is met" : `${unmet.length} blocking ${unmet.length === 1 ? "item" : "items"} not met`}
        </p>
        <Meter value={met} max={counted.length} label="Checks met" valueText={`${met} of ${counted.length} checks met`} barClassName="w-20" />
      </RailBlock>
      <RailBlock id="records-h" label="On the record">
        <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-table">
          {records.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={cn("min-w-0 text-pretty", !v && "text-tertiary")}>{v ?? "Not yet"}</dd>
            </div>
          ))}
        </dl>
      </RailBlock>
      <div className="flex flex-col items-start gap-2 border-t border-border pt-5">
        {next && (
          <Link href={next.href} className={buttonVariants({ variant: "default" })}>
            {next.label}
          </Link>
        )}
        {next?.href === "#s-ready" && (
          <a href="#s-authorize" className={buttonVariants({ variant: "secondary" })}>
            Authorize the submission
          </a>
        )}
        <p className="text-meta text-pretty text-muted-foreground">This app never submits. A person does, and this page is the record of it.</p>
      </div>
    </>
  );

  return (
    <PageFrame width="wide">
      <SectionKeys
        acts={[
          { key: "a", label: "Authorize the submission", target: "#authorize-form" },
        ]}
      />
      <StageColumns rail={rail} railLabel="Readiness and the next act">
        <div className="border-t border-border">
        <Section n={1} id="s-ready" title="Readiness" aside={<span className="text-meta text-muted-foreground tabular-nums">{checklist.length} checks</span>}>
          <ul className="flex flex-col">
            {checklist.map((item) => {
              const open = !item.ok || !!item.vacuous;
              const blocking = item.blocking && !item.ok && !item.unchecked;
              return (
                <li key={item.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-x-2 border-t border-border py-2 text-table first:border-t-0">
                  <span aria-hidden className={cn("self-start pt-0.5", !open ? "text-tertiary" : "text-foreground")}>
                    {!open ? <Check className="size-3.5" /> : blocking ? <Circle className="size-3.5" strokeWidth={2.5} /> : <Minus className="size-3.5" />}
                  </span>
                  <span className="min-w-0">
                    <span className={cn(open && "font-semibold")}>{item.label}</span>
                    <span className="sr-only">: {!open ? "met" : item.vacuous ? "not yet" : item.unchecked ? "not checked" : item.blocking ? "not met, blocking" : "not yet"}</span>
                    {open && (
                      <span aria-hidden className="ml-2 text-meta text-muted-foreground">
                        {item.unchecked ? "Not checked" : item.blocking && !item.vacuous ? "Blocking" : "Not yet"}
                      </span>
                    )}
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
                    {item.key === "final_qa" && !item.ok && (
                      <span className="mt-1 block">
                        <TextLink href={finalQaHref}>Review › Final QA</TextLink>
                      </span>
                    )}
                    {item.key === "open_gates" && !item.ok && (
                      <span className="mt-1 block">
                        <TextLink href={`/rfps/${rfp_id}/requirements?filter=gates`}>Decide them on Triage › Requirements</TextLink>
                      </span>
                    )}
                    {item.key === "required_artifacts" && item.unchecked && <NoArtifactsForm rfpId={rfp_id} actorName={me} submit={submitNoArtifacts} />}
                    {item.key === "submit_checks" && submitCard && !authorization && (
                      <span className="mt-2 block">
                        <StageChecks rfpId={rfp_id} {...submitCard} confirm={confirmChecks} setMethod={setMethodAction} />
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          <ComplianceMatrix rfpId={rfp_id} rows={matrix.rows} met={matrix.met} downloadHref={`/rfps/${rfp_id}/submission/matrix`} confirm={confirmInstructionAction} placements={placements} suggest={suggestPlacementsAction} />
          {checklist.find((i) => i.key === "package_files" && !i.ok) && (
            <Quiet>
              Export the files first on <TextLink href={`/rfps/${rfp_id}/export`}>Submit › Export</TextLink>, so the authorization covers them.
            </Quiet>
          )}
        </Section>

        <Section n={2} id="s-authorize" title="Authorize the submission" ev={ev("submission.authorized")} aside={authorization ? <span className="text-meta text-muted-foreground">Authorized</span> : null}>
          {authorization && (
            <Facts
              rows={[
                ["Authorized by", `${who(authorization.authorized_by)}, ${formatDateTime(authorization.authorized_at)}`],
                ["Method", label(authorization.submission_method)],
                ["Package", authorization.package_version],
                ["Checksum", <span key="c" className="font-mono text-meta break-all">{authorization.package_checksum}</span>],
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

        <Section n={3} id="s-receipt" title="Receipt" ev={ev("submission.receipt_recorded")} aside={receipt ? <span className="text-meta text-muted-foreground">{label(receipt.delivery_status)}</span> : null}>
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
          <Later open={!!authorization && !receipt} summary={receipt ? "Record another receipt" : "Record receipt"}>
            <ReceiptForm rfpId={rfp_id} actorName={me} methods={E.SUBMISSION_METHOD} confirmationTypes={E.CONFIRMATION_TYPE} authorizedMethod={authorization?.submission_method} submit={submitReceipt} />
          </Later>
        </Section>

        {receipt && (
          <Quiet>
            {outcome ? `Outcome: ${label(outcome.final_outcome).toLowerCase()}. ` : ""}The outcome is recorded on <TextLink href={debriefHref}>Debrief</TextLink>
            {outcome ? ", with the CRM's disposition beside it." : "."}
          </Quiet>
        )}
        </div>
      </StageColumns>
    </PageFrame>
  );
}
