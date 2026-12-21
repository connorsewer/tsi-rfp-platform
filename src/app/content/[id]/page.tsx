import { notFound } from "next/navigation";
import { sentBefore } from "@/lib/library/sent-before";
import { countGrouped, groupedNumber } from "@/lib/format/count";
import { ListBar } from "@/components/library/detail/list-bar";
import { listPlace } from "@/lib/library/list-place";
import { loadLibraryRows } from "@/lib/library/load";
import { titleParts } from "@/lib/library/reading";
import { DetailPage } from "@/components/library/detail/detail-page";
import { ContentPanel, EntryNotices, EvidenceList, ReviewsPanel, SideFacts, TrustChip, UsagePanel } from "@/components/library/detail/panels";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { EntryTags } from "@/components/library/detail/entry-tags";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { NotDuplicate } from "@/components/library/detail/not-duplicate";
import { TrustDecisionSheet } from "@/components/library/detail/trust-decision-sheet";
import { ContentEditor } from "@/components/library/detail/content-editor";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { lobLabel, shortDate, topicLabel, typeLabel } from "@/components/library/labels";
import { getDb } from "@/lib/domain/db";
import { entryPage } from "@/lib/library/entry-page";
import { trustLead } from "@/lib/library/trust-lead";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { ChangesReview } from "@/components/export/changes-review";
import { DeleteRecord } from "@/components/shell/delete-record";
import { deleteContentAction } from "@/app/work/delete-actions";
import { contentDeletePreview } from "@/lib/library/delete";
import { actorName } from "@/lib/shell/people";
import { askOwner, suggestOwner } from "@/lib/library/owner-suggest";
import {
  acceptSuggestionsAction,
  assignOwner,
  setEntryWriterAction,
  createItemReviewLink,
  findEntries,
  keepSeparateEntry,
  recordTrustDecision,
  replaceWith,
  saveAndApprove,
  saveContentEdit,
  setDocumentDetailsAction,
  setEntryRecheckAction,
  setOneClientAction,
  setValidThroughAction,
  setRestrictedAction,
  setEntryTagsAction,
  setEntryTypeAction,
} from "./actions";
import { TAG_VALUES } from "@/lib/library/bulk-choices";
import { SETTABLE_TYPES } from "@/lib/library/entry-acts";
import { cadenceMonths, cadenceWords, ENTRY_CADENCE_MONTHS, entryCycleOptions, isEntryCycleChoice } from "@/lib/library/review-cadence";
import { NEVER } from "@/lib/library/keeping-terms";
import { RecheckEditor } from "@/components/library/detail/recheck-editor";
import { RestrictedEditor } from "@/components/library/detail/restricted-editor";
import { OneClientEditor } from "@/components/library/detail/one-client-editor";
import { DocumentDetailsEditor } from "@/components/library/detail/document-details-editor";
import { oneClientMark, oneClientRead } from "@/lib/library/one-client";
import { RESTRICTED_OPTIONS, restrictedOf } from "@/lib/library/restricted";
import { content_items } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import type { OutcomeSignal } from "@/lib/outcomes/outcomes";
import type { ShippedEvidence } from "@/lib/library/shipped";
import { AddDocument } from "@/components/library/add-document";
import { addDocument, decideLibraryChange } from "../actions";
import { DOC_TYPES, type DocType } from "@/lib/retrieve/import/document-classify";
import { isRetired } from "@/lib/domain/trust-sets";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

/** Past this many characters the heading cuts the question, so the page offers the whole of it. */
const LONG_QUESTION = 160;

export const dynamic = "force-dynamic";

/** D-097: a document's Replace file act, which adds the newer copy and retires this one. */
function replaceFile(item: typeof content_items.$inferSelect) {
  if (item.origin !== "document_library" || isRetired(item.trust_status)) return undefined;
  const m = item.metadata as { doc_type?: unknown; entity?: unknown };
  const doc_type: DocType = (DOC_TYPES as readonly unknown[]).includes(m.doc_type) ? (m.doc_type as DocType) : "document";
  return <AddDocument add={addDocument} trigger="quiet" replaces={{ id: item.content_item_id, title: item.title, doc_type, entity: m.entity === "TSI Canada" ? "TSI Canada" : "TSI" }} />;
}

/** D-213: a document's date, entity and person, as the importer read them from its file name, corrected in place. */
function correctDocument(item: typeof content_items.$inferSelect) {
  const m = item.metadata as { file?: unknown; valid_through?: unknown; entity?: unknown; person?: unknown };
  if (item.origin !== "document_library" || !m.file || isRetired(item.trust_status)) return undefined;
  return (
    <DocumentDetailsEditor
      validThrough={typeof m.valid_through === "string" ? m.valid_through.slice(0, 10) : ""}
      entity={m.entity === "TSI Canada" ? "TSI Canada" : "TSI"}
      person={typeof m.person === "string" ? m.person : ""}
      saveFields={setDocumentDetailsAction.bind(null, item.content_item_id)}
      saveDate={setValidThroughAction.bind(null, item.content_item_id)}
    />
  );
}

export async function generateMetadata({ params }: PageProps<"/content/[id]">) {
  const { id } = await params;
  // The title only; the page itself loads the rest once.
  const item = getDb().select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  return { title: item ? `${item.title.slice(0, 60)} · Library · Signet` : "Library · Signet" };
}

/** Post-mortem results for answers that cited this item, e.g. "Cited in 2 wins · 1 rework mark". */
function outcomeFact(s: OutcomeSignal): string | null {
  const parts = [
    s.won ? `Cited in ${s.won} ${s.won === 1 ? "win" : "wins"}` : null,
    s.lost ? `${s.lost} ${s.lost === 1 ? "loss" : "losses"}` : null,
    s.reuse ? `${s.reuse} reuse ${s.reuse === 1 ? "mark" : "marks"}` : null,
    s.rework ? `${s.rework} rework ${s.rework === 1 ? "mark" : "marks"}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** D-156: the bids it went out in (D-152), e.g. "Sent in 6 bids, 2 won, last Aug 4". The same date form as Used (D-256). */
function shippedFact(e: ShippedEvidence): string {
  const last = shortDate(e.last_shipped);
  return [`Sent in ${e.bids} ${e.bids === 1 ? "bid" : "bids"}`, e.won ? `${e.won} won` : null, last ? `last ${last}` : null].filter(Boolean).join(", ");
}

/** An empty section keeps its card and band and says so inside (rule 14), instead of a loose line under the answer. */
/** The History band, so a closed card still says what it holds: "Cited in 2 drafts · 5 looked at it · 1 review". */
function historyWords(cited: number, looked: number, reviews: number): string {
  return [
    cited ? `Cited in ${countGrouped(cited, "draft")}` : "Not cited yet",
    looked ? `${groupedNumber(looked)} looked at it` : null,
    reviews ? countGrouped(reviews, "review") : "No reviews",
  ]
    .filter(Boolean)
    .join(" · ");
}

const none = (words: string) => <p className="text-table text-muted-foreground">{words}</p>;

/** WO-UI-11, docs/ui/pages/content-detail.md; one scrolling page. */
export default async function ContentDetailPage({ params, searchParams }: PageProps<"/content/[id]">) {
  await showViewerTimes();
  const signed = await me();
  const { id } = await params;
  // Opened from a Library search: the answer marks its words.
  const sp = await searchParams;
  const search = typeof sp.q === "string" ? sp.q.slice(0, 200) : null;
  // Opened from a cleanup list: where it sits, to step to the next (D-258 part 4).
  const at = typeof sp.at === "string" && /^\d{1,6}$/.test(sp.at) ? Number(sp.at) : null;
  const db = getDb();
  const page = entryPage(db, id);
  if (!page) notFound();
  const { detail, outcomes, shipped, decided, approved, retired, replacedBy, verdicts, waiting, verdict, cadence, open, alsoReview } = page;
  const { item, ledger, sources, usage, roster } = detail;
  const history = versionLines(db, item, roster);
  // The trust sheet's checks and an expert's suggestion, read as Ask's card for the same decision reads them.
  const lead = trustLead(db, item.content_item_id, verdict);
  // A viewer reads the entry; editing, review and trust decisions are a writer's.
  const canWrite = signed.role !== "viewer";
  const editable = canWrite && isEditable(item);
  const suggestion = [open.topic ? `topic ${topicLabel(open.topic)}` : null, open.lob ? `line of business ${lobLabel(open.lob)}` : null].filter(Boolean).join(", ") || null;
  const typeOptions = (SETTABLE_TYPES as readonly string[]).includes(item.content_type) ? SETTABLE_TYPES.map((t) => ({ value: t, label: typeLabel(t) })) : null;
  // D-145: only a super admin is offered Delete.
  const deletable = (await seesSuperAdminEdits()) ? contentDeletePreview(db, id) : null;
  // One line of facts, each only when it says something.
  // Owner, type, topics, line of business, use and "also review" live in the side column (L-4), so the
  // line keeps what the side column doesn't lead with: how it did. When it was checked is under Dates (D-257).
  const facts = [
    outcomes ? outcomeFact(outcomes) : null,
    shipped ? shippedFact(shipped) : null,
  ].filter(Boolean);

  const heading = titleParts(item.title);
  const place = typeof sp.list === "string" ? listPlace(loadLibraryRows(db), item.content_item_id, { list: sp.list, at, sort: typeof sp.sort === "string" ? sp.sort : null, grouped: sp.g === "1", next: typeof sp.n === "string" ? sp.n : null }, new Date()) : null;
  return (
    <PageFrame>
      <PageHeader
        title={
          <span className="line-clamp-3 @2xl:line-clamp-2">
            {/* The area prefix quiet, as in the list and the preview (D-258). */}
            {heading.prefix && <span className="font-normal text-tertiary">{heading.prefix} · </span>}
            {heading.question}
          </span>
        }
        meta={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <TrustChip status={item.trust_status} by={decided ? actorName(item.approver_id, roster) : null} sent={sentBefore(db, { ids: [item.content_item_id] }).get(item.content_item_id)} />
            <span>{facts.join(" · ")}</span>
          </span>
        }
      />
      {/* A paragraph-long question is cut in the heading; the whole of it opens here, by keyboard too. */}
      {item.title.length > LONG_QUESTION && (
        <details className="group/q -mt-5 max-w-measure text-table">
          <summary className={cn(LINK_ALONE, "w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
            <span className="group-open/q:hidden">Show the whole question</span>
            <span className="hidden group-open/q:inline">Hide the whole question</span>
          </summary>
          <p className="mt-2 text-pretty whitespace-pre-line">{heading.question}</p>
        </details>
      )}
      {place && <ListBar place={place} />}
      <EntryNotices item={item} conditions={detail.conditions} replacedBy={replacedBy} verdict={verdict} />
      <DetailPage
        content={
            <ContentEditor
              card={{ id: "answer-h", title: item.origin === "document_library" ? "Document" : "Answer", bodyClassName: "p-4 @4xl:px-5" }}
              title={item.title}
              body={item.content_text_or_reference}
              version={item.version}
              approved={approved}
              editable={editable}
              history={history}
              save={saveContentEdit.bind(null, item.content_item_id)}
              saveAndApprove={approved ? saveAndApprove.bind(null, item.content_item_id) : undefined}
              copy={item.origin === "document_library" ? undefined : { trustStatus: item.trust_status, conditions: detail.conditions }}
              wordHref={`/content/${item.content_item_id}/word`}
              review={canWrite ? { people: detail.people, create: createItemReviewLink.bind(null, item.content_item_id), owner: askOwner(item.owner_id, signed.personId, roster) } : undefined}
              actions={
                !canWrite ? (
                  <WhoCan action="app/content/[id]/actions.ts saveContentEdit" act="edit, send for review or decide trust" />
                ) : (
                <>
                  <TrustDecisionSheet
                    contentItemId={item.content_item_id}
                    title={item.title}
                    trustStatus={item.trust_status}
                    actorName={signed.name}
                    historyCount={ledger.length}
                    checks={lead.checks}
                    action={recordTrustDecision}
                    replace={retired ? undefined : replaceWith.bind(null, item.content_item_id)}
                    find={retired ? undefined : findEntries.bind(null, item.content_item_id)}
                    suggested={lead.suggested}
                    quiet={place?.at === null}
                  />
                </>
                )
              }
            >
              <ContentPanel item={item} search={search} replace={canWrite ? replaceFile(item) : undefined} correct={canWrite ? correctDocument(item) : undefined} />
            </ContentEditor>
        }
        sections={waiting.length ? [{ id: "changes", title: "Proposed changes", count: waiting.length, body: <ChangesReview rows={waiting} decide={decideLibraryChange} framed={false} /> }] : []}
        historyMeta={historyWords(sources.length, usage.length, ledger.length + verdicts.length)}
        history={[
          // D-256: what these cards hold, so neither reads as Used. Drafts write a source reference for each entry they cite.
          sources.length ? { id: "evidence", title: "Cited in drafts", count: sources.length, body: <EvidenceList sources={sources} />, flush: true } : { id: "evidence", title: "Cited in drafts", body: none(page.use.sent ? "No draft has cited it yet. Bids sent from outside Signet do not show here." : "No draft has cited it yet.") },
          usage.length ? { id: "usage", title: "Drafts that looked at it", count: usage.length, body: <UsagePanel usage={usage} />, flush: true } : { id: "usage", title: "Drafts that looked at it", body: none("No draft has looked at it yet.") },
          ledger.length || verdicts.length ? { id: "reviews", title: "Reviews", count: ledger.length + verdicts.length, body: <ReviewsPanel ledger={ledger} roster={roster} verdicts={verdicts} />, flush: true } : { id: "reviews", title: "Reviews", body: none("No trust decisions recorded yet.") },
        ]}
        side={
          <>
          <SideFacts
            item={item}
            roster={roster}
            refine={detail.refine}
            neverSet={detail.neverSet}
            cleanup={page.cleanup}
            use={page.use}
            dates={page.dates}
            cadence={cadence}
            alsoReview={alsoReview}
            restricted={
              signed.role !== "viewer" && !retired ? (
                <RestrictedEditor
                  restricted={!!restrictedOf(item.metadata)}
                  reasons={restrictedOf(item.metadata)?.reasons ?? []}
                  options={RESTRICTED_OPTIONS}
                  save={setRestrictedAction.bind(null, item.content_item_id)}
                />
              ) : undefined
            }
            oneClient={
              canWrite && !retired ? (
                <OneClientEditor marked={oneClientMark(item.metadata)?.value ?? null} read={oneClientRead(item.metadata, item.content_hash)} save={setOneClientAction.bind(null, item.content_item_id)} />
              ) : undefined
            }
            recheck={
              // D-554: how often it is checked is anyone's to change who is signed in.
              item.content_type !== "attachment" && !retired ? (
                <RecheckEditor
                  due={cadence.due?.slice(0, 10) ?? ""}
                  cadence={isEntryCycleChoice(item.review_cadence) ? item.review_cadence : ""}
                  cadences={entryCycleOptions(item.domain_tags, item.review_cadence).map((c) => ({ value: c, label: c === NEVER ? "Never" : cadenceWords(ENTRY_CADENCE_MONTHS[c]) }))}
                  policyWords={cadenceWords(cadenceMonths(item.domain_tags))}
                  showDate={approved}
                  save={setEntryRecheckAction.bind(null, item.content_item_id)}
                />
              ) : undefined
            }
            tags={
              <EntryTags
                topics={item.domain_tags}
                lobs={item.line_of_business_tags}
                type={item.content_type}
                options={{
                  topic: TAG_VALUES.topic.map((t) => ({ value: t, label: topicLabel(t) })),
                  lob: TAG_VALUES.lob.map((l) => ({ value: l, label: lobLabel(l) })),
                  type: typeOptions,
                }}
                suggestion={suggestion}
                setTags={setEntryTagsAction.bind(null, item.content_item_id)}
                setType={setEntryTypeAction.bind(null, item.content_item_id)}
                accept={acceptSuggestionsAction.bind(null, item.content_item_id)}
              />
            }
            unfold={canWrite && <NotDuplicate keep={keepSeparateEntry.bind(null, item.content_item_id)} />}
            writer={<OwnerPicker noun="writer" everyone ownerName={item.writer_id ? actorName(item.writer_id, roster) : null} ownerId={item.writer_id} people={detail.people} assign={setEntryWriterAction.bind(null, item.content_item_id)} />}
            owner={<OwnerPicker noun="expert" everyone ownerName={item.owner_id ? actorName(item.owner_id, roster) : null} ownerId={item.owner_id} people={detail.people} assign={assignOwner.bind(null, item.content_item_id)} suggestion={suggestOwner(db, item)} />}
          />
          {deletable && (
            <DeleteRecord
              what="library entry"
              name={deletable.title}
              goes={deletable.goes.map((g) => `${g.count.toLocaleString()} ${g.label}`)}
              stays={
                deletable.cited_by
                  ? `${deletable.cited_by.toLocaleString()} RFP ${deletable.cited_by === 1 ? "answer cites" : "answers cite"} it and ${deletable.cited_by === 1 ? "keeps its" : "keep their"} words; a revision drafts without it. To keep it findable but out of drafting, retire it instead.`
                  : "To keep it findable but out of drafting, retire it instead."
              }
              id={id}
              idField="content_item_id"
              act={deleteContentAction}
              after="/content"
              className="mt-2 self-start px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
            />
          )}
          </>
        }
      />
    </PageFrame>
  );
}
