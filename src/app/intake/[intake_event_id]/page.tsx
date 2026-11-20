import { notFound } from "next/navigation";
import { actorLabel, whoActedOn } from "@/lib/activity/actor-kind";
import { ClassificationChip, DuplicateFlag } from "@/components/intake/chips";
import { IntakeList } from "@/components/intake/intake-list";
import { ClassifyButton, IntakeDecisionForm } from "@/components/intake/review-form";
import { RouteStatusLine } from "@/components/intake/route-status";
import { routeLinkAgain } from "@/app/intake/actions";
import { isAgentReference, isAskReference } from "@/lib/intake/intake-actions";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { WhoCan } from "@/components/shell/who-can";
import { formatDateTime } from "@/components/rfp/dates";
import { monthDayYear } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { PageHeader } from "@/components/tsi/page-header";
import { SECTION_LABEL, Workbench, WorkbenchHead, WorkbenchPane, WorkbenchStep } from "@/components/tsi/workbench";
import { BenchFootSlot } from "@/components/tsi/bench-foot";
import { SubNav } from "@/components/tsi/sub-nav";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { eventLabel } from "@/lib/activity/events";
import { getDb } from "@/lib/domain/db";
import { intakeDetailPage } from "@/lib/intake/detail-page";
import { CLASSIFIER_FAILED, intakeList, outcomeLabel, routeChoices } from "@/lib/intake/intake-view";
import { openRfps } from "@/lib/intake/addenda";
import { DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { CrumbName } from "@/components/shell/crumb-name";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const H2 = SECTION_LABEL;
const TABS = [
  { key: "source", label: "Source" },
  { key: "activity", label: "Activity" },
] as const;

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-table">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="pt-px text-meta text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-pretty">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const Suggested = () => <SuggestedTag className="ml-1.5" />;

/**
 * docs/ui/pages/intake.md (WO-UI-28). List-detail: the queue stays on the left so J/K walks
 * it; the detail reads the system's suggestion, then records a person's outcome.
 */
/** The breadcrumb's share of a long subject, as an RFP's or entry's name is clipped there. */
const crumbName = (subject: string) => (subject.length > 60 ? `${subject.slice(0, 58).trimEnd()}…` : subject);

export default async function IntakeDetailPage({ params, searchParams }: PageProps<"/intake/[intake_event_id]">) {
  await showViewerTimes();
  const signed = await me();
  const { intake_event_id } = await params;
  const tab = ((await searchParams) as Record<string, string | undefined>).tab ?? "source";
  const db = getDb();
  const page = intakeDetailPage(db, intake_event_id);
  if (!page) notFound();
  const { row, detail, failure, duplicates, convertedName, roster, events, citations, classified, reading, item, routedTo, route, nextId, step, decided, documents, fileCount, portalName, noticeUrl, filesCleared } = page;
  const who = (id: string | null) => actorName(id, roster);
  const actedBy = whoActedOn(db, events, roster);
  const list = intakeList(db);
  const rfps = openRfps(db);
  const routeTo = routeChoices(db);
  const canAddPeople = await seesSuperAdminEdits();
  const canWrite = await seesWriterEdits();
  const nextHref = nextId ? `/intake/${nextId}` : "/intake";

  return (
    <Workbench
      listLabel="Intake queue"
      detailLabel={row.subject_line ?? "No subject"}
      list={
        <>
          <PageHeader className="shrink-0 px-(--gutter) pt-5 pb-3" title="Intake" />
          <IntakeList rows={list} selectedId={intake_event_id} compact />
        </>
      }
    >
      <CrumbName name={crumbName(row.subject_line ?? "No subject")} />
      <WorkbenchPane>
        <div className="flex max-w-measure flex-col gap-4">
          <div className="flex flex-col gap-2">
            {step && <WorkbenchStep label="Intake" at={step.at} count={step.count} prev={step.prevId ? { href: `/intake/${step.prevId}` } : null} next={step.nextId ? { href: `/intake/${step.nextId}` } : null} />}
            <WorkbenchHead
              title={row.subject_line ?? "No subject"}
              meta={
                <>
                  Received {formatDateTime(row.received_datetime)} · {label(row.source_channel)}
                  {row.sender_name ? ` · ${row.sender_name}` : ""}
                </>
              }
            />
            {/* No loose "Not read" under the title: the Signet's read block below says it once, with its act. */}
            {(classified || row.duplicate_of_intake_event_id || detail.demo || convertedName) && (
            <div className="flex flex-wrap items-center gap-2">
              {classified && <ClassificationChip classification={row.classification} />}
              {classified && <ConfidenceMeter value={row.recommendation_confidence} />}
              <DuplicateFlag duplicateOf={row.duplicate_of_intake_event_id} />
              {detail.demo && <Tag>Demo data</Tag>}
              {convertedName && (
                <TextLink href={`/rfps/${row.converted_rfp_id}`} className="text-table">
                  Open {convertedName}
                </TextLink>
              )}
            </div>
            )}
          </div>

          {detail.portal && (
            <section aria-labelledby="why-h" className="flex flex-col gap-2 border-t border-border pt-4">
              <h3 id="why-h" className={H2}>
                Why this came in
              </h3>
              <p className="text-body text-pretty">
                {detail.portal.source_name} notice from {detail.portal.buyer}, posted {monthDayYear(/^\d{4}-\d{2}-\d{2}$/.test(detail.portal.posted) ? `${detail.portal.posted}T12:00:00Z` : detail.portal.posted)}
                {detail.portal.due ? `, responses due ${formatDateTime(detail.portal.due)}` : ""}.{" "}
                {detail.portal.url && (
                  <a href={detail.portal.url} target="_blank" rel="noreferrer" className="prose-link focus-visible:focus-ring">
                    Open the notice
                  </a>
                )}
              </p>
              <ul className="flex list-disc flex-col gap-1 pl-5 text-table text-pretty">
                {detail.portal.why.map((w) => (
                  <li key={w}>{w}</li>
                ))}
                {/* Once the item is read, the decision form shows the live fit line; before that, the one from when it came in. */}
                {!item.fit && detail.portal.fit_at_import && <li>Past bids like this: {detail.portal.fit_at_import}</li>}
              </ul>
              {detail.portal.watch.length > 0 && (
                <Facts rows={[["Check first", <ul key="watch" className="flex flex-col gap-1">{detail.portal.watch.map((w) => <li key={w}>{w}</li>)}</ul>]]} />
              )}
            </section>
          )}

          {(fileCount > 0 || detail.portal || row.portal_url) && (
            <section aria-labelledby="files-h" className="flex flex-col gap-2 border-t border-border pt-4">
              <h3 id="files-h" className={H2}>
                Files
              </h3>
              <div className="flex flex-col gap-4">
                {detail.files.length > 0 && (
                  <ul className="flex flex-col gap-2 text-table">
                    {detail.files.map((f) => {
                      const href = `/intake/${intake_event_id}/file/${f.checksum}`;
                      if (filesCleared)
                        return (
                          <li key={f.checksum}>
                            <span className="break-all">{f.original_filename}</span>
                            <span className="block text-meta text-muted-foreground tabular-nums">{(f.size_bytes / 1024).toFixed(1)} KB · Cleared by retention</span>
                          </li>
                        );
                      return (
                        <li key={f.checksum}>
                          <a href={href} target="_blank" rel="noopener noreferrer" className={cn(LINK_ALONE, "break-all")}>
                            {f.original_filename}
                          </a>
                          <span className="block text-meta text-muted-foreground tabular-nums">
                            {(f.size_bytes / 1024).toFixed(1)} KB ·{" "}
                            <a href={`${href}?download`} className="rounded-xs underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                              Download
                            </a>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {documents.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="text-meta text-muted-foreground">Posted on {portalName}. They open there.</p>
                    <ul className="flex flex-col gap-2 text-table">
                      {documents.map((d) => (
                        <li key={d.url}>
                          <TextLink href={d.url} target="_blank" rel="noopener noreferrer" className="break-all">
                            {d.label}
                          </TextLink>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {fileCount === 0 && (
                  <p className="text-table text-pretty text-muted-foreground">
                    {detail.portal || row.portal_url ? (
                      <>
                        {portalName} did not list any files with this notice.
                        {noticeUrl && (
                          <>
                            {" "}
                            <a href={noticeUrl} target="_blank" rel="noreferrer" className="prose-link focus-visible:focus-ring">
                              Open the notice
                            </a>{" "}
                            to see what it has.
                          </>
                        )}
                      </>
                    ) : (
                      "No files came with this item."
                    )}
                  </p>
                )}
              </div>
            </section>
          )}

          <section aria-labelledby="read-h" className="flex flex-col gap-2 border-t border-border pt-4">
            <h3 id="read-h" className={H2}>
              What the system read
            </h3>
            {failure ? (
              <div className="flex flex-col gap-1 text-table text-pretty">
                <p>
                  {CLASSIFIER_FAILED}
                  {canWrite && !decided && (
                    <>
                      {" "}
                      <ClassifyButton intake_event_id={intake_event_id} retry />
                    </>
                  )}
                </p>
                <details className="text-muted-foreground">
                  <summary className="w-fit cursor-pointer rounded-xs text-meta outline-none select-none focus-visible:focus-ring">Details</summary>
                  <p className="mt-1 text-meta break-words">{failure}</p>
                </details>
              </div>
            ) : row.recommendation_rationale ? (
              <p className="text-body text-pretty">{row.recommendation_rationale}</p>
            ) : reading ? (
              <p className="text-table text-muted-foreground">Reading it now. The suggestion shows here when it is done; you can route it by hand meanwhile.</p>
            ) : (
              <p className="text-table text-muted-foreground">
                Not read by Signet yet.
                {canWrite && !decided && (
                  <>
                    {" "}
                    <ClassifyButton intake_event_id={intake_event_id} />
                  </>
                )}
              </p>
            )}
            {citations.length > 0 && (
              <ul className="flex flex-col gap-1.5 text-table">
                {citations.map((c, i) => (
                  <li key={i} className="border-l-2 border-border pl-3 text-pretty">
                    {/* Quote marks only for words the email or its files say; a paraphrase reads as one. Reads stored before the check have no flag and keep their marks. */}
                    {c.evidence_text && (c.verbatim === false ? <span>{c.evidence_text} </span> : <span>&ldquo;{c.evidence_text}&rdquo; </span>)}
                    <span className="text-meta text-muted-foreground">
                      {c.locator_value || "The email"}
                      {c.verbatim === false && " · paraphrased"}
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

          {/* Possible duplicates are read before the outcome, not in a tab under it. */}
          {duplicates.length > 0 && (
            <section aria-labelledby="duplicates-h" className="flex flex-col gap-2 border-t border-border pt-4">
              <h3 id="duplicates-h" className={H2}>
                Possible duplicates
              </h3>
              <ul className="flex flex-col gap-2 text-table">
                {duplicates.map((d) => (
                  <li key={d.intake_event_id}>
                    <TextLink href={`/intake/${d.intake_event_id}`}>{d.subject_line ?? "No subject"}</TextLink>
                    <span className="block text-meta text-muted-foreground">
                      {label(d.reason)} · received {formatDateTime(d.received_datetime)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-meta text-muted-foreground">Matched on subject, issuer inside 30 days and file checksum. No model involved.</p>
            </section>
          )}

          <section aria-labelledby="outcome-h" className="flex flex-col gap-3 border-t border-border pt-4">
            {/* An open form already reads "Outcome"; the heading shows only over a recorded one. */}
            <h3 id="outcome-h" className={row.converted_rfp_id || row.review_outcome ? H2 : "sr-only"}>
              Outcome
            </h3>
            {row.converted_rfp_id ? (
              <p className="text-table">
                {row.review_outcome === "added_to_rfp" ? "Added to the RFP" : "Converted"} by {who(row.reviewed_by)}
                {row.reviewed_at ? ` on ${formatDateTime(row.reviewed_at)}` : ""}.{" "}
                <TextLink inline href={`/rfps/${row.converted_rfp_id}`}>Open {convertedName ?? "the RFP"}</TextLink>
              </p>
            ) : row.review_outcome ? (
              <>
                <p className="flex flex-wrap items-center gap-2 text-table">
                  <StatePill done>{routedTo ? `Routed to ${routedTo.name}` : outcomeLabel(row.review_outcome)}</StatePill>
                  <span className="text-muted-foreground">
                    by {who(row.reviewed_by)}
                    {row.reviewed_at ? `, ${formatDateTime(row.reviewed_at)}` : ""}
                  </span>
                </p>
                {/* D-176: where the routed item stands with its person, and a fresh link and note. */}
                {route && <RouteStatusLine route={route} routeAgain={canWrite ? routeLinkAgain : undefined} />}
                {canWrite && (
                  <details>
                    <summary className={cn(LINK_ALONE, "w-fit cursor-pointer text-table select-none")}>Change outcome</summary>
                    <div className="pt-3">
                      <IntakeDecisionForm item={item} rfps={rfps} people={routeTo} actorName={who(signed.actorId)} canAddPeople={canAddPeople} />
                    </div>
                  </details>
                )}
              </>
            ) : canWrite ? (
              <IntakeDecisionForm item={item} rfps={rfps} people={routeTo} actorName={who(signed.actorId)} nextHref={nextHref} canAddPeople={canAddPeople} pinned />
            ) : (
              <WhoCan action="app/intake/actions.ts review" act="decide what happens to an intake item" />
            )}
          </section>

          <section className="flex flex-col gap-4 border-t border-border pt-4">
            <SubNav
              label="Intake detail"
              items={TABS.map((t) => ({
                href: `/intake/${intake_event_id}${t.key === "source" ? "" : `?tab=${t.key}`}`,
                label: t.label,
                active: tab === t.key,
              }))}
            />
            {tab === "source" && (
              <Facts
                rows={[
                  // The header already says when, how and from whom it came; only what it doesn't say is here.
                  ...(row.sender_email ? ([["Email", <span key="email" className="break-all">{row.sender_email}</span>]] as Array<[string, React.ReactNode]>) : []),
                  ...(row.source_name && row.source_name !== DEMO_SOURCE_NAME && row.source_name !== label(row.source_channel) ? ([["Source", row.source_name]] as Array<[string, React.ReactNode]>) : []),
                  ...(row.portal_name ? ([["Portal", <>{row.portal_name}{row.portal_url && <span className="block text-meta break-all text-muted-foreground">{row.portal_url}</span>}</>]] as Array<[string, React.ReactNode]>) : []),
                  ...(isAskReference(row.raw_message_reference)
                    ? ([["Added", "From Ask, in the words of whoever added it"]] as Array<[string, React.ReactNode]>)
                    : isAgentReference(row.raw_message_reference)
                    ? ([["Added", "From an outside agent's request, in its words, pressed by whoever added it"]] as Array<[string, React.ReactNode]>)
                    : row.raw_message_reference
                    ? ([
                        [
                          "Message ID",
                          row.raw_message_reference.startsWith("sha256:") ? (
                            "None in the email. Duplicates are matched on its bytes."
                          ) : (
                            <span key="message-id" className="font-mono text-meta break-all">{row.raw_message_reference}</span>
                          ),
                        ],
                      ] as Array<[string, React.ReactNode]>)
                    : []),
                  ["Notes", <span key="notes" className="whitespace-pre-line">{detail.notes ?? "None"}</span>],
                ]}
              />
            )}
            {tab === "activity" && (
              <ol className="flex flex-col gap-2.5 text-table">
                {events.map((e) => (
                  <li key={e.sequence} className="border-l-2 border-border pl-3">
                    <span className="font-semibold">
                      {eventLabel(e.event_type)}
                    </span>
                    <span className="block text-meta text-muted-foreground tabular-nums">
                      {formatDateTime(e.event_at)} · {actorLabel(actedBy(e))}
                    </span>
                    {e.reason && <span className="block text-pretty text-muted-foreground">{e.reason}</span>}
                  </li>
                ))}
                {events.length === 0 && <li className="text-muted-foreground">Nothing recorded yet.</li>}
              </ol>
            )}
          </section>
        </div>
      </WorkbenchPane>
      <BenchFootSlot />
    </Workbench>
  );
}
