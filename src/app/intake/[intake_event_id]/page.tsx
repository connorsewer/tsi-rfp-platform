import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { PageHeader, Panel } from "@/components/rfp/page-header";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { ClassificationChip, DuplicateFlag } from "@/components/intake/chips";
import { ReviewForm } from "@/components/intake/review-form";
import { getDb } from "@/lib/domain/db";
import { intake_events, workflow_events } from "@/lib/domain/schema";
import { classificationFailures, convertedRfpName, duplicateCandidates, intakeDetail } from "@/lib/intake/intake";
import { DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import type { SourceLocator } from "@/lib/domain/source-reference";

export const dynamic = "force-dynamic";

function Field({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase text-muted-foreground">{term}</dt>
      <dd className="mt-0.5 text-[15px]">{children}</dd>
    </div>
  );
}

export default async function IntakeDetailPage({ params }: PageProps<"/intake/[intake_event_id]">) {
  const { intake_event_id } = await params;
  const db = getDb();
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) notFound();

  const detail = intakeDetail(db, intake_event_id);
  const failure = classificationFailures(db).get(intake_event_id);
  const duplicates = duplicateCandidates(db, intake_event_id); // a page read never rewrites a classification
  const convertedName = convertedRfpName(db, row.converted_rfp_id);
  const events = db
    .select()
    .from(workflow_events)
    .where(eq(workflow_events.intake_event_id, intake_event_id))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const citations = (events.findLast((e) => e.event_type === "intake_event.classified")?.metadata as { citations?: SourceLocator[] } | undefined)?.citations ?? [];

  return (
    <>
      <PageHeader
        title={row.subject_line ?? "Intake event"}
        lede={`Received ${formatDateTime(row.received_datetime)} through ${label(row.source_channel).toLowerCase()}. Nothing here has created an RFP unless the state says so.`}
        actions={
          <Link
            href="/intake"
            className="inline-flex h-9 items-center rounded-sm border border-input bg-card px-3 text-sm font-semibold outline-offset-2 hover:border-accent hover:text-accent-strong focus-visible:outline-2 focus-visible:outline-ring"
          >
            Back to the queue
          </Link>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid gap-5">
          <Panel className="p-5">
            <div className="flex flex-wrap items-center gap-2">
              <ClassificationChip classification={row.classification} unavailable={Boolean(failure)} />
              {!failure && <ConfidenceBand value={row.recommendation_confidence} />}
              <DuplicateFlag duplicateOf={row.duplicate_of_intake_event_id} />
              {detail.demo && (
                <span className="inline-flex items-center rounded-sm border border-border px-2 py-0.5 text-xs font-semibold text-muted-foreground">Demo data</span>
              )}
            </div>

            <h2 className="mt-4 text-base font-semibold">What the system read</h2>
            {failure ? (
              <div className="mt-2 rounded-sm border border-gov-amber/35 bg-gov-amber-tint px-3 py-2 text-sm text-gov-amber">
                <p className="font-semibold">Classification unavailable, review manually.</p>
                <p className="mt-1 text-pretty">The provider returned: {failure}</p>
                <p className="mt-1 text-pretty">Routing does not depend on it. Pick an outcome below and the record will carry your reason.</p>
              </div>
            ) : row.recommendation_rationale ? (
              <p className="mt-2 max-w-2xl text-pretty text-[15px]">{row.recommendation_rationale}</p>
            ) : (
              <p className="mt-2 max-w-2xl text-pretty text-sm text-muted-foreground">
                Not classified yet. Run the classifier below, or route it by hand — the classifier is a suggestion either way.
              </p>
            )}

            {citations.length > 0 && (
              <div className="mt-3">
                <h3 className="text-[11px] font-semibold uppercase text-muted-foreground">Cited from</h3>
                {/* The message itself is the source: there is no package to link into yet. */}
                <ul className="mt-1 grid gap-1.5">
                  {citations.map((locator, i) => (
                    <li key={i} className="text-sm">
                      <span className="font-semibold">{locator.locator_value}</span>
                      <span className="text-muted-foreground"> in {label(locator.source_object_type)}</span>
                      {locator.evidence_text && <span className="mt-0.5 block text-pretty text-muted-foreground">&ldquo;{locator.evidence_text}&rdquo;</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="mt-5 grid gap-x-6 gap-y-4 border-t border-border pt-4 sm:grid-cols-2">
              <Field term="Suggested action">{row.recommended_action ? label(row.recommended_action) : <span className="text-muted-foreground">None yet</span>}</Field>
              <Field term="Suggested line of business">
                {row.recommended_line_of_business ? label(row.recommended_line_of_business) : <span className="text-muted-foreground">Not suggested</span>}
              </Field>
              <Field term="Human review">{row.human_review_required ? "Required" : "Not required"}</Field>
              <Field term="State">
                {label(row.state)}
                {convertedName && (
                  <Link
                    href={`/rfps/${row.converted_rfp_id}`}
                    className="mt-0.5 block text-xs text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {convertedName}
                  </Link>
                )}
              </Field>
            </dl>
          </Panel>

          <Panel className="p-5">
            <h2 className="text-base font-semibold">Your decision</h2>
            <p className="mt-1 max-w-2xl text-pretty text-sm text-muted-foreground">
              The system&rsquo;s reading stays above, whatever you choose here. Your name and reason go on the record.
            </p>
            <div className="mt-4">
              <ReviewForm
                intake_event_id={intake_event_id}
                actor_id={DEMO_ACTOR_ID}
                already_reviewed={row.review_outcome}
                suggested={{
                  rfp_name: row.subject_line ?? "",
                  issuer_name: row.sender_name ?? row.source_name ?? "",
                  line_of_business: row.recommended_line_of_business,
                }}
              />
            </div>
          </Panel>

          <Panel className="p-5">
            <h2 className="text-base font-semibold">What happened</h2>
            <ol className="mt-3 grid gap-3">
              {events.map((event) => (
                <li key={event.sequence} className="grid gap-0.5 border-l-2 border-border pl-3">
                  <span className="text-[15px] font-semibold">{event.event_type}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatDateTime(event.event_at)} · {event.actor_id} ({label(event.actor_type)})
                  </span>
                  {event.reason && <span className="text-pretty text-sm text-muted-foreground">{event.reason}</span>}
                </li>
              ))}
            </ol>
          </Panel>
        </div>

        <div className="grid gap-5 self-start">
          <Panel className="p-5">
            <h2 className="text-base font-semibold">Where it came from</h2>
            <dl className="mt-3 grid gap-4">
              <Field term="Sender">
                {row.sender_name ?? <span className="text-muted-foreground">Not recorded</span>}
                {row.sender_email && <span className="mt-0.5 block break-all text-xs text-muted-foreground">{row.sender_email}</span>}
              </Field>
              <Field term="Source">
                {label(row.source_channel)}
                {row.source_name && <span className="mt-0.5 block text-xs text-muted-foreground">{row.source_name === DEMO_SOURCE_NAME ? "Seeded demo row" : row.source_name}</span>}
              </Field>
              {row.portal_name && (
                <Field term="Portal">
                  {row.portal_name}
                  {row.portal_url && (
                    <span className="mt-0.5 block break-all text-xs text-muted-foreground">{row.portal_url}</span>
                  )}
                </Field>
              )}
              <Field term="Notes">{detail.notes ?? <span className="text-muted-foreground">None</span>}</Field>
            </dl>
          </Panel>

          <Panel className="p-5">
            <h2 className="text-base font-semibold">Files held</h2>
            {detail.files.length === 0 ? (
              <p className="mt-2 text-pretty text-sm text-muted-foreground">
                No files yet. Add them with a new intake event, or download the package once this becomes an RFP.
              </p>
            ) : (
              <ul className="mt-3 grid gap-2">
                {detail.files.map((file) => (
                  <li key={file.checksum} className="grid gap-0.5">
                    <span className="break-all text-[15px]">{file.original_filename}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {(file.size_bytes / 1024).toFixed(1)} KB · sha256 {file.checksum.slice(0, 12)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Files move into the package when a person converts this to an RFP.</p>
          </Panel>

          <Panel className="p-5">
            <h2 className="text-base font-semibold">Duplicate candidates</h2>
            {duplicates.length === 0 ? (
              <p className="mt-2 text-pretty text-sm text-muted-foreground">None. Matched on subject, issuer inside 30 days, and file checksum — no model involved.</p>
            ) : (
              <ul className="mt-3 grid gap-3">
                {duplicates.map((candidate) => (
                  <li key={candidate.intake_event_id} className="grid gap-0.5">
                    <Link
                      href={`/intake/${candidate.intake_event_id}`}
                      className="text-[15px] font-semibold text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      {candidate.subject_line ?? "No subject"}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {label(candidate.reason)} · received {formatDateTime(candidate.received_datetime)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
