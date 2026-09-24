import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ClassificationChip, DuplicateFlag } from "@/components/intake/chips";
import { IntakeList } from "@/components/intake/intake-list";
import { ClassifyButton, IntakeDecisionForm } from "@/components/intake/review-form";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { eventLabel } from "@/lib/activity/events";
import { getDb } from "@/lib/domain/db";
import { intake_events, people, workflow_events } from "@/lib/domain/schema";
import type { SourceLocator } from "@/lib/domain/source-reference";
import { classificationFailures, convertedRfpName, duplicateCandidates, intakeDetail } from "@/lib/intake/intake";
import { CLASSIFIER_FAILED, decisionItem, intakeList, outcomeLabel } from "@/lib/intake/intake-view";
import { openRfps } from "@/lib/intake/addenda";
import { isClassifying } from "@/lib/intake/auto-classify";
import { DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const H2 = "text-[13px] font-semibold";
const TABS = [
  { key: "source", label: "Source" },
  { key: "files", label: "Files" },
  { key: "duplicates", label: "Duplicates" },
  { key: "activity", label: "Activity" },
] as const;

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-xs text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-pretty">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Suggested = () => <span className="ml-1.5 inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-[11px] text-muted-foreground">suggested</span>;

/**
 * docs/ui/pages/intake.md (WO-UI-28). List-detail: the queue stays on the left so J/K walks
 * it; the detail reads the system's suggestion, then records a person's outcome.
 */
export default async function IntakeDetailPage({ params, searchParams }: PageProps<"/intake/[intake_event_id]">) {
  const { intake_event_id } = await params;
  const tab = ((await searchParams) as Record<string, string | undefined>).tab ?? "source";
  const db = getDb();
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) notFound();

  const list = intakeList(db);
  const detail = intakeDetail(db, intake_event_id);
  const failure = classificationFailures(db).get(intake_event_id);
  const duplicates = duplicateCandidates(db, intake_event_id); // a page read never rewrites a classification
  const convertedName = convertedRfpName(db, row.converted_rfp_id);
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const who = (id: string | null) => actorName(id, roster);
  const events = db.select().from(workflow_events).where(eq(workflow_events.intake_event_id, intake_event_id)).orderBy(asc(workflow_events.sequence)).all();
  const citations = (events.findLast((e) => e.event_type === "intake_event.classified")?.metadata as { citations?: SourceLocator[] } | undefined)?.citations ?? [];
  const classified = row.classification !== "unclassified" && !failure;
  const reading = !classified && !failure && isClassifying(intake_event_id);
  const item = decisionItem(db, row, Boolean(failure));
  const rfps = openRfps(db);
  const decided = row.converted_rfp_id || row.review_outcome;

  return (
    <div data-bleed className="flex h-full min-h-0">
      <aside className="hidden w-[360px] shrink-0 flex-col border-r border-border lg:flex">
        <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-2">
          <Link href="/intake" className="text-[13px] font-semibold hover:underline">
            Intake
          </Link>
          <span className="text-xs text-muted-foreground tabular-nums">{list.length}</span>
        </div>
        <IntakeList rows={list} selectedId={intake_event_id} compact />
      </aside>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-10">
        <div className="flex max-w-[68ch] flex-col gap-5">
          <header className="flex flex-col gap-2">
            <h1 className="text-lg leading-6 font-semibold text-pretty">{row.subject_line ?? "No subject"}</h1>
            <p className="text-[13px] text-muted-foreground">
              Received {formatDateTime(row.received_datetime)} · {label(row.source_channel)}
              {row.sender_name ? ` · ${row.sender_name}` : ""}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <ClassificationChip classification={row.classification} unavailable={Boolean(failure)} />
              {classified && <ConfidenceMeter value={row.recommendation_confidence} />}
              <DuplicateFlag duplicateOf={row.duplicate_of_intake_event_id} />
              {detail.demo && <Tag>Demo data</Tag>}
              {convertedName && (
                <Link href={`/rfps/${row.converted_rfp_id}`} className="text-[13px] text-link underline underline-offset-2">
                  Open {convertedName}
                </Link>
              )}
            </div>
            {!decided && !classified && !reading && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <ClassifyButton intake_event_id={intake_event_id} retry={Boolean(failure)} />
              </div>
            )}
          </header>

          <section aria-labelledby="read-h" className="flex flex-col gap-2 border-t border-border pt-4">
            <h2 id="read-h" className={H2}>
              What the system read
            </h2>
            {failure ? (
              <div className="flex flex-col gap-1 text-[13px] text-pretty">
                <p>{CLASSIFIER_FAILED}</p>
                <details className="text-muted-foreground">
                  <summary className="cursor-pointer text-xs select-none">Details</summary>
                  <p className="mt-1 text-xs break-words">{failure}</p>
                </details>
              </div>
            ) : row.recommendation_rationale ? (
              <p className="text-[15px] leading-6 text-pretty">{row.recommendation_rationale}</p>
            ) : reading ? (
              <p className="text-[13px] text-muted-foreground">Reading it now. The suggestion shows here when it&rsquo;s done; you can route it by hand meanwhile.</p>
            ) : (
              <p className="text-[13px] text-muted-foreground">Not read yet. Read it now, or route it by hand.</p>
            )}
            {citations.length > 0 && (
              <ul className="flex flex-col gap-1 text-[13px]">
                {citations.map((c, i) => (
                  <li key={i} className="border-l-2 border-border pl-3 text-pretty">
                    {c.evidence_text && <span>&ldquo;{c.evidence_text}&rdquo; </span>}
                    <span className="text-xs text-muted-foreground">
                      {label(c.source_object_type)}, {c.locator_value}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {classified && (
              <Facts
                rows={[
                  ["Action", <>{row.recommended_action ? label(row.recommended_action) : "None"}<Suggested /></>],
                  ["Line of business", <>{row.recommended_line_of_business ? label(row.recommended_line_of_business) : "Not suggested"}{row.recommended_line_of_business && <Suggested />}</>],
                  ["Human review", row.human_review_required ? "Required" : "Not required"],
                ]}
              />
            )}
          </section>

          <section aria-labelledby="outcome-h" className="flex flex-col gap-3 border-t border-border pt-4">
            <h2 id="outcome-h" className={H2}>
              Record an outcome
            </h2>
            {row.converted_rfp_id ? (
              <p className="text-[13px]">
                {row.review_outcome === "added_to_rfp" ? "Added to the RFP" : "Converted"} by {who(row.reviewed_by)}
                {row.reviewed_at ? ` on ${formatDateTime(row.reviewed_at)}` : ""}.{" "}
                <Link href={`/rfps/${row.converted_rfp_id}`} className="text-link underline underline-offset-2">
                  Open {convertedName ?? "the RFP"}
                </Link>
              </p>
            ) : row.review_outcome ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-[13px]">
                  <StatePill done>{outcomeLabel(row.review_outcome)}</StatePill>
                  <span className="text-muted-foreground">
                    by {who(row.reviewed_by)}
                    {row.reviewed_at ? `, ${formatDateTime(row.reviewed_at)}` : ""}
                  </span>
                </p>
                <details>
                  <summary className="cursor-pointer text-[13px] text-link underline decoration-link/40 underline-offset-2">Change outcome</summary>
                  <div className="pt-3">
                    <IntakeDecisionForm item={item} rfps={rfps} actorName={who(DEMO_ACTOR_ID)} />
                  </div>
                </details>
              </>
            ) : (
              <IntakeDecisionForm item={item} rfps={rfps} actorName={who(DEMO_ACTOR_ID)} />
            )}
          </section>

          <section className="flex flex-col gap-3 border-t border-border pt-3">
            <nav aria-label="Intake detail" className="flex gap-4 border-b border-border text-[13px]">
              {TABS.map((t) => (
                <Link
                  key={t.key}
                  href={`/intake/${intake_event_id}${t.key === "source" ? "" : `?tab=${t.key}`}`}
                  scroll={false}
                  aria-current={tab === t.key ? "page" : undefined}
                  className={cn("-mb-px border-b-2 pb-2", tab === t.key ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}
                >
                  {t.label}
                  {t.key === "files" && detail.files.length > 0 && <span className="ml-1 text-tertiary tabular-nums">{detail.files.length}</span>}
                  {t.key === "duplicates" && duplicates.length > 0 && <span className="ml-1 text-tertiary tabular-nums">{duplicates.length}</span>}
                </Link>
              ))}
            </nav>
            {tab === "source" && (
              <Facts
                rows={[
                  ["Sender", <>{row.sender_name ?? "Not recorded"}{row.sender_email && <span className="block text-xs break-all text-muted-foreground">{row.sender_email}</span>}</>],
                  ["How it arrived", label(row.source_channel)],
                  ["Source", row.source_name === DEMO_SOURCE_NAME ? "Seeded demo row" : (row.source_name ?? "Not recorded")],
                  ...(row.portal_name ? ([["Portal", <>{row.portal_name}{row.portal_url && <span className="block text-xs break-all text-muted-foreground">{row.portal_url}</span>}</>]] as Array<[string, React.ReactNode]>) : []),
                  ...(row.raw_message_reference
                    ? ([
                        [
                          "Message ID",
                          row.raw_message_reference.startsWith("sha256:") ? (
                            "None in the email. Duplicates are matched on its bytes."
                          ) : (
                            <span key="message-id" className="font-mono text-xs break-all">{row.raw_message_reference}</span>
                          ),
                        ],
                      ] as Array<[string, React.ReactNode]>)
                    : []),
                  ["Notes", <span key="notes" className="whitespace-pre-line">{detail.notes ?? "None"}</span>],
                ]}
              />
            )}
            {tab === "files" &&
              (detail.files.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">No files yet. They move into a package when a person converts this to an RFP or adds it to one.</p>
              ) : (
                <ul className="flex flex-col gap-1.5 text-[13px]">
                  {detail.files.map((f) => (
                    <li key={f.checksum}>
                      <span className="break-all">{f.original_filename}</span>
                      <span className="block text-xs text-muted-foreground tabular-nums">
                        {(f.size_bytes / 1024).toFixed(1)} KB · sha256 <span className="font-mono">{f.checksum.slice(0, 12)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ))}
            {tab === "duplicates" && (
              <>
                <p className="text-xs text-muted-foreground">Matched on subject, issuer inside 30 days and file checksum. No model involved.</p>
                {duplicates.length === 0 ? (
                  <p className="text-[13px] text-muted-foreground">No duplicate candidates.</p>
                ) : (
                  <ul className="flex flex-col gap-1.5 text-[13px]">
                    {duplicates.map((d) => (
                      <li key={d.intake_event_id}>
                        <Link href={`/intake/${d.intake_event_id}`} className="text-link underline underline-offset-2">
                          {d.subject_line ?? "No subject"}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {label(d.reason)} · received {formatDateTime(d.received_datetime)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {tab === "activity" && (
              <ol className="flex flex-col gap-2 text-[13px]">
                {events.map((e) => (
                  <li key={e.sequence} className="border-l-2 border-border pl-3">
                    <span className="font-medium" title={e.event_type}>
                      {eventLabel(e.event_type)}
                    </span>
                    <span className="block text-xs text-muted-foreground tabular-nums">
                      {formatDateTime(e.event_at)} · {e.actor_type === "user" ? who(e.actor_id) : <span className="font-mono">{e.actor_id}</span>}
                    </span>
                    {e.reason && <span className="block text-pretty text-muted-foreground">{e.reason}</span>}
                  </li>
                ))}
                {events.length === 0 && <li className="text-muted-foreground">Nothing recorded yet.</li>}
              </ol>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
