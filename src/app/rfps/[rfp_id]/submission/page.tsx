import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { GovernanceChip, StateChip } from "@/components/rfp/chips";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { PageHeader, Panel } from "@/components/rfp/page-header";
import { AuthorizationForm, OutcomeForm, ReceiptForm } from "@/components/submission/forms";
import { getDb } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import { rfp_opportunities } from "@/lib/domain/schema";
import { latestAuthorization, latestOutcome, latestReceipt, submissionChecklist } from "@/lib/export/submission";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { submitAuthorization, submitOutcome, submitReceipt } from "./actions";

export const metadata = { title: "Submission · TSI RFX platform" };
export const dynamic = "force-dynamic";

const LABEL = "text-xs font-semibold uppercase text-muted-foreground";

export default async function SubmissionPage({ params }: PageProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = await db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const checklist = submissionChecklist(db, rfp_id);
  const authorization = latestAuthorization(db, rfp_id);
  const receipt = latestReceipt(db, rfp_id);
  const outcome = latestOutcome(db, rfp_id);
  const unmet = checklist.filter((item) => item.blocking && !item.ok);

  return (
    <>
      <PageHeader
        title="Submission"
        lede="This app never submits; a person does. What is here is the record of that person's decision: what was still open, who authorized it, what came back, and how it ended."
      />

      <div className="grid gap-5">
        <Panel className="p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold">Before you submit</h2>
              <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
                {unmet.length === 0
                  ? "Every blocking item is met."
                  : `${unmet.length} blocking ${unmet.length === 1 ? "item is" : "items are"} not met. You can still authorize, but you have to write down why.`}
              </p>
            </div>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              RFP state <StateChip state={rfp.lifecycle_state} />
            </p>
          </div>
          <ul className="grid gap-3">
            {checklist.map((item) => (
              <li key={item.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-l border-border pl-4">
                <GovernanceChip
                  verdict={item.ok ? "green" : item.blocking ? "red" : "amber"}
                  explain={item.blocking ? "Blocking: an authorization over this needs a written condition." : "Recorded for the audit trail, not a blocker."}
                >
                  {item.ok ? "Met" : item.blocking ? "Not met" : "Not yet"}
                </GovernanceChip>
                <span className="text-[15px] font-semibold">{item.label}</span>
                <span className="text-pretty text-sm text-muted-foreground">{item.detail}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel className="p-6">
          <h2 className="text-base font-semibold">Authorize the submission</h2>
          <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
            Always a person (BR-017, BR-019). The checksum is taken over the export files as they stand, so the authorization points at a
            specific package rather than at a moment in time.
          </p>
          {authorization && (
            <dl className="mb-5 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <Pair name="Authorized by" value={authorization.authorized_by} />
              <Pair name="Method" value={label(authorization.submission_method)} />
              <Pair name="Package" value={authorization.package_version} />
              <Pair name="Authorized" value={formatDateTime(authorization.authorized_at)} />
              <div className="sm:col-span-2 lg:col-span-4">
                <dt className={LABEL}>Package checksum</dt>
                <dd className="mt-0.5 break-all font-mono text-xs">{authorization.package_checksum}</dd>
              </div>
              {authorization.conditions.length > 0 && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <dt className={LABEL}>Conditions</dt>
                  <dd className="mt-1 grid gap-1">
                    {authorization.conditions.map((condition) => (
                      <p key={condition} className="text-pretty">{condition}</p>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
          )}
          <AuthorizationForm
            rfpId={rfp_id}
            actorId={DEMO_ACTOR_ID}
            methods={E.SUBMISSION_METHOD}
            defaultMethod={rfp.submission_method[0]}
            submit={submitAuthorization}
          />
        </Panel>

        <Panel className="p-6">
          <h2 className="text-base font-semibold">Record the receipt</h2>
          <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
            Proof that it landed, captured by the person who sent it. Nothing here contacts the portal.
          </p>
          {receipt && (
            <dl className="mb-5 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <Pair name="Submitted by" value={receipt.submitted_by} />
              <Pair name="Submitted" value={formatDateTime(receipt.submitted_at)} />
              <Pair name="Confirmation" value={label(receipt.confirmation_type)} />
              <Pair name="Delivery" value={label(receipt.delivery_status)} />
              {receipt.confirmation_identifier && <Pair name="Identifier" value={receipt.confirmation_identifier} />}
              {receipt.evidence_references.length > 0 && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <dt className={LABEL}>Evidence</dt>
                  <dd className="mt-0.5 break-all">{receipt.evidence_references.join(", ")}</dd>
                </div>
              )}
            </dl>
          )}
          <ReceiptForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} methods={E.SUBMISSION_METHOD} confirmationTypes={E.CONFIRMATION_TYPE} submit={submitReceipt} />
        </Panel>

        <Panel className="p-6">
          <h2 className="text-base font-semibold">Record the outcome</h2>
          <p className="mt-1 mb-5 max-w-2xl text-pretty text-sm text-muted-foreground">
            The Zoho deal and this RFP record are two different sources. When they disagree the record says so and stops; resolving it is a
            person&apos;s call, not the tool&apos;s (BR-010).
          </p>
          {outcome && (
            <dl className="mb-5 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className={LABEL}>Reconciliation</dt>
                <dd className="mt-0.5">
                  <GovernanceChip
                    verdict={outcome.reconciliation_status === "aligned" ? "green" : outcome.reconciliation_status === "mismatch" ? "red" : "amber"}
                    explain="A mismatch never closes an RFP on its own."
                  >
                    {label(outcome.reconciliation_status)}
                  </GovernanceChip>
                </dd>
              </div>
              <Pair name="Final outcome" value={label(outcome.final_outcome)} />
              <Pair name="Deal status" value={outcome.deal_status ?? "—"} />
              <Pair name="RFP disposition" value={outcome.rfp_disposition ?? "—"} />
              <Pair name="Confirmed by" value={outcome.confirmed_by ?? "—"} />
              {outcome.outcome_reason && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <dt className={LABEL}>Why</dt>
                  <dd className="mt-0.5 text-pretty">{outcome.outcome_reason}</dd>
                </div>
              )}
            </dl>
          )}
          <OutcomeForm rfpId={rfp_id} actorId={DEMO_ACTOR_ID} outcomes={E.FINAL_OUTCOME} submit={submitOutcome} />
        </Panel>
      </div>
    </>
  );
}

function Pair({ name, value }: { name: string; value: string }) {
  return (
    <div>
      <dt className={LABEL}>{name}</dt>
      <dd className="mt-0.5 font-semibold">{value}</dd>
    </div>
  );
}
