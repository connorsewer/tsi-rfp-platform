import { asc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ClassificationChip, DuplicateFlag } from "@/components/intake/chips";
import { IntakeList } from "@/components/intake/intake-list";
import { ClassifyButton, IntakeDecisionForm } from "@/components/intake/review-form";
import { RouteStatusLine } from "@/components/intake/route-status";
import { routeStatus } from "@/lib/intake/route-link";
import { routeLinkAgain } from "@/app/intake/actions";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { formatDateTime } from "@/components/rfp/dates";
import { monthDayYear } from "@/lib/format/date";
import { label } from "@/components/rfp/labels";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { eventLabel } from "@/lib/activity/events";
import { getDb } from "@/lib/domain/db";
import { intake_events, people, workflow_events } from "@/lib/domain/schema";
import type { SourceLocator } from "@/lib/domain/source-reference";
import { classificationFailures, convertedRfpName, duplicateCandidates, intakeDetail, portalDocuments, routedOwners } from "@/lib/intake/intake";
import { CLASSIFIER_FAILED, decisionItem, intakeList, outcomeLabel, routeChoices } from "@/lib/intake/intake-view";
import { openRfps } from "@/lib/intake/addenda";
import { isClassifying } from "@/lib/intake/auto-classify";
import { DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { SuggestedTag } from "@/components/tsi/suggested-tag";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const dynamic = "force-dynamic";

const H2 = "text-title-sm font-semibold";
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
export default async function IntakeDetailPage({ params, searchParams }: PageProps<"/intake/[intake_event_id]">) {
  await showViewerTimes();
  const signed = await me();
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
  const citations = (events.findLast((e) => e.event_type === "intake_event.classified")?.metadata as { citations?: Array<SourceLocator & { verbatim?: boolean }> } | undefined)?.citations ?? [];
  const classified = row.classification !== "unclassified" && !failure;
  const reading = !classified && !failure && isClassifying(intake_event_id);
  const item = decisionItem(db, row, Boolean(failure));
  const rfps = openRfps(db);
  const routeTo = routeChoices(db);
  const routedTo = row.review_outcome === "routed" ? routedOwners(db, [intake_event_id]).get(intake_event_id) : undefined;
  const route = row.review_outcome === "routed" ? routeStatus(db, intake_event_id) : null;
  const canAddPeople = await seesSuperAdminEdits();
  // Audit A5-17: an outcome moves on to the next item still waiting, oldest first after this one, or back to the list.
  const waiting = db.select({ id: intake_events.intake_event_id }).from(intake_events).where(isNull(intake_events.review_outcome)).orderBy(asc(intake_events.received_datetime)).all().map((w) => w.id);
  const at = waiting.indexOf(intake_event_id);
  const nextId = [...waiting.slice(at + 1), ...waiting.slice(0, Math.max(at, 0))].find((id) => id !== intake_event_id);
  const nextHref = nextId ? `/intake/${nextId}` : "/intake";
  const decided = row.converted_rfp_id || row.review_outcome;
  const documents = portalDocuments(detail.portal);
  const fileCount = detail.files.length + documents.length;
  const portalName = detail.portal?.source_name ?? row.portal_name ?? "the portal";
  const noticeUrl = detail.portal?.url ?? row.portal_url;

  return (
    <div data-bleed className="flex h-full min-h-0">
      <aside className="hidden w-[360px] shrink-0 flex-col border-r border-border @3xl:flex">
        <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pb-2">
          <Link href="/intake" className="rounded-xs text-title-sm font-semibold outline-none hover:underline focus-visible:focus-ring">
            Intake
          </Link>
          <span className="text-meta text-muted-foreground tabular-nums">{list.length}</span>
        </div>
        <IntakeList rows={list} selectedId={intake_event_id} compact />
      </aside>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-10">
        <div className="flex max-w-measure flex-col gap-6">
          <div className="flex flex-col gap-2">
            <PageHeader
              title={row.subject_line ?? "No subject"}
              meta={
                <>
                  Received {formatDateTime(row.received_datetime)} · {label(row.source_channel)}
                  {row.sender_name ? ` · ${row.sender_name}` : ""}
                </>
              }
            />
            <div className="flex flex-wrap items-center gap-2">
              <ClassificationChip classification={row.classification} unavailable={Boolean(failure)} />
              {classified && <ConfidenceMeter value={row.recommendation_confidence} />}
              <DuplicateFlag duplicateOf={row.duplicate_of_intake_event_id} />
              {detail.demo && <Tag>Demo data</Tag>}
              {convertedName && (
                <TextLink href={`/rfps/${row.converted_rfp_id}`} className="text-table">
                  Open {convertedName}
                </TextLink>
              )}
            </div>
            {!decided && !classified && !reading && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <ClassifyButton intake_event_id={intake_event_id} retry={Boolean(failure)} />
              </div>
            )}
          </div>

          {detail.portal && (
            <section aria-labelledby="why-h" className="flex flex-col gap-2 border-t border-border pt-4">
              <h2 id="why-h" className={H2}>
                Why this came in
              </h2>
              <p className="text-reading text-pretty">
                {detail.portal.source_name} notice from {detail.portal.buyer}, posted {monthDayYear(/^\d{4}-\d{2}-\d{2}$/.test(detail.portal.posted) ? `${detail.portal.posted}T12:00:00Z` : detail.portal.posted)}
                {detail.portal.due ? `, responses due ${formatDateTime(detail.portal.due)}` : ""}.{" "}
                {detail.portal.url && (
                  <a href={detail.portal.url} target="_blank" rel="noreferrer" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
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
              <h2 id="files-h" className={H2}>
                Files
              </h2>
              <div className="flex flex-col gap-4">
                {detail.files.length > 0 && (
                  <ul className="flex flex-col gap-2 text-table">
                    {detail.files.map((f) => {
                      const href = `/intake/${intake_event_id}/file/${f.checksum}`;
                      return (
                        <li key={f.checksum}>
                          <a href={href} target="_blank" rel="noreferrer" className="rounded-xs break-all text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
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
                          <a href={d.url} target="_blank" rel="noreferrer" className="rounded-xs break-all text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
                            {d.label}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {fileCount === 0 && (
                  <p className="text-table text-pretty text-muted-foreground">
                    {detail.portal || row.portal_url ? (
                      <>
                        {portalName} didn&rsquo;t list any files with this notice.
                        {noticeUrl && (
                          <>
                            {" "}
                            <a href={noticeUrl} target="_blank" rel="noreferrer" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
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
            <h2 id="read-h" className={H2}>
              What the system read
            </h2>
            {failure ? (
              <div className="flex flex-col gap-1 text-table text-pretty">
                <p>{CLASSIFIER_FAILED}</p>
                <details className="text-muted-foreground">
                  <summary className="w-fit cursor-pointer rounded-xs text-meta outline-none select-none focus-visible:focus-ring">Details</summary>
                  <p className="mt-1 text-meta break-words">{failure}</p>
                </details>
              </div>
            ) : row.recommendation_rationale ? (
              <p className="text-reading text-pretty">{row.recommendation_rationale}</p>
            ) : reading ? (
              <p className="text-table text-muted-foreground">Reading it now. The suggestion shows here when it&rsquo;s done; you can route it by hand meanwhile.</p>
            ) : (
              <p className="text-table text-muted-foreground">Not read yet. Read it now, or route it by hand.</p>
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

          {/* Audit A5-17: possible duplicates are read before the outcome, not in a tab under it. */}
          {duplicates.length > 0 && (
            <section aria-labelledby="duplicates-h" className="flex flex-col gap-2 border-t border-border pt-4">
              <h2 id="duplicates-h" className={H2}>
                Possible duplicates
              </h2>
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
            {/* Audit SH-18: an open form already reads "Outcome"; the heading shows only over a recorded one. */}
            <h2 id="outcome-h" className={row.converted_rfp_id || row.review_outcome ? H2 : "sr-only"}>
              Outcome
            </h2>
            {row.converted_rfp_id ? (
              <p className="text-table">
                {row.review_outcome === "added_to_rfp" ? "Added to the RFP" : "Converted"} by {who(row.reviewed_by)}
                {row.reviewed_at ? ` on ${formatDateTime(row.reviewed_at)}` : ""}.{" "}
                <TextLink href={`/rfps/${row.converted_rfp_id}`}>Open {convertedName ?? "the RFP"}</TextLink>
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
                {route && <RouteStatusLine route={route} routeAgain={routeLinkAgain} />}
                <details>
                  <summary className="w-fit cursor-pointer rounded-xs text-table text-link underline-offset-2 outline-none select-none hover:underline focus-visible:focus-ring">Change outcome</summary>
                  <div className="pt-3">
                    <IntakeDecisionForm item={item} rfps={rfps} people={routeTo} actorName={who(signed.actorId)} canAddPeople={canAddPeople} />
                  </div>
                </details>
              </>
            ) : (
              <IntakeDecisionForm item={item} rfps={rfps} people={routeTo} actorName={who(signed.actorId)} nextHref={nextHref} canAddPeople={canAddPeople} />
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
                  ["Sender", <>{row.sender_name ?? "Not recorded"}{row.sender_email && <span className="block text-meta break-all text-muted-foreground">{row.sender_email}</span>}</>],
                  ["How it arrived", label(row.source_channel)],
                  ["Source", row.source_name === DEMO_SOURCE_NAME ? "Seeded demo row" : (row.source_name ?? "Not recorded")],
                  ...(row.portal_name ? ([["Portal", <>{row.portal_name}{row.portal_url && <span className="block text-meta break-all text-muted-foreground">{row.portal_url}</span>}</>]] as Array<[string, React.ReactNode]>) : []),
                  ...(row.raw_message_reference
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
                    <span className="font-semibold" title={e.event_type}>
                      {eventLabel(e.event_type)}
                    </span>
                    <span className="block text-meta text-muted-foreground tabular-nums">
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
