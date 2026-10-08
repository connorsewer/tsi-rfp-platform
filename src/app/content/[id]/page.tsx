import { notFound } from "next/navigation";
import { DetailPage } from "@/components/library/detail/detail-page";
import { ContentPanel, EntryNotices, EvidenceList, ReviewsPanel, SideFacts, TrustChip, UsagePanel } from "@/components/library/detail/panels";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { EntryTags } from "@/components/library/detail/entry-tags";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { NotDuplicate } from "@/components/library/detail/not-duplicate";
import { TrustDecisionSheet } from "@/components/library/detail/trust-decision-sheet";
import { ContentEditor, SendEntryForReview } from "@/components/library/detail/content-editor";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { lobLabel, shortDate, topicLabel, typeLabel } from "@/components/library/labels";
import { getDb } from "@/lib/domain/db";
import { loadContentDetail, mustAlsoReview } from "@/lib/library/detail";
import { beforeApprove } from "@/lib/library/before-approve";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { waitingOnEntry } from "@/lib/library/change-home";
import { changeRows } from "@/lib/export/changes-view";
import { ChangesReview } from "@/components/export/changes-review";
import { DeleteRecord } from "@/components/shell/delete-record";
import { deleteContentAction } from "@/app/work/delete-actions";
import { contentDeletePreview } from "@/lib/library/delete";
import { actorName } from "@/lib/shell/people";
import { suggestOwner } from "@/lib/library/owner-suggest";
import { openVerdict, verdictsFor } from "@/lib/library/expert-verdicts";
import {
  acceptSuggestionsAction,
  assignOwner,
  createItemReviewLink,
  findEntries,
  keepSeparateEntry,
  recordTrustDecision,
  replaceWith,
  saveAndApprove,
  saveContentEdit,
  setEntryRecheckAction,
  setRestrictedAction,
  setEntryTagsAction,
  setEntryTypeAction,
} from "./actions";
import { TAG_VALUES } from "@/lib/library/bulk-choices";
import { openSuggestions, SETTABLE_TYPES } from "@/lib/library/entry-acts";
import { cadenceMonths, cadenceWords, ENTRY_CADENCE_MONTHS, ENTRY_CADENCES, isEntryCadence, recheckDue } from "@/lib/library/review-cadence";
import { RecheckEditor } from "@/components/library/detail/recheck-editor";
import { RestrictedEditor } from "@/components/library/detail/restricted-editor";
import { RESTRICTED_OPTIONS, restrictedOf } from "@/lib/library/restricted";
import { content_items } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { outcomeSignals, type OutcomeSignal } from "@/lib/outcomes/outcomes";
import { shippedEvidence, type ShippedEvidence } from "@/lib/library/shipped";
import { AddDocument } from "@/components/library/add-document";
import { addDocument, decideLibraryChange } from "../actions";
import { DOC_TYPES, type DocType } from "@/lib/retrieve/import/document-classify";
import { isRetired } from "@/lib/domain/trust-sets";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const dynamic = "force-dynamic";

/** D-097: a document's Replace file act, which adds the newer copy and retires this one. */
function replaceFile(item: typeof content_items.$inferSelect) {
  if (item.origin !== "document_library" || isRetired(item.trust_status)) return undefined;
  const m = item.metadata as { doc_type?: unknown; entity?: unknown };
  const doc_type: DocType = (DOC_TYPES as readonly unknown[]).includes(m.doc_type) ? (m.doc_type as DocType) : "document";
  return <AddDocument add={addDocument} trigger="quiet" replaces={{ id: item.content_item_id, title: item.title, doc_type, entity: m.entity === "TSI Canada" ? "TSI Canada" : "TSI" }} />;
}

export async function generateMetadata({ params }: PageProps<"/content/[id]">) {
  const { id } = await params;
  // Audit L-20: the title only; the page itself loads the rest once.
  const item = getDb().select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, id)).get();
  return { title: item ? `${item.title.slice(0, 60)} · Library · TSI RFX` : "Library · TSI RFX" };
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

/** D-156: the bids it went out in (D-152), e.g. "Sent in 6 bids, 2 won, last Aug 2026". */
function shippedFact(e: ShippedEvidence): string {
  const last = e.last_shipped ? new Date(e.last_shipped).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : null;
  return [`Sent in ${e.bids} ${e.bids === 1 ? "bid" : "bids"}`, e.won ? `${e.won} won` : null, last ? `last ${last}` : null].filter(Boolean).join(", ");
}

/** P5: what the entry has none of yet, said once under the answer instead of three empty tabs. */
function emptyLine(sources: number, usage: number, reviews: number): string | null {
  const none = [!sources && "sources", !reviews && "trust decisions"].filter(Boolean) as string[];
  const parts = [none.length ? `No ${none.join(" or ")} recorded yet.` : null, !usage ? "No RFP in this tool has drawn on it yet." : null].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

/** WO-UI-11, docs/ui/pages/content-detail.md; one scrolling page since audit 2 P5. */
export default async function ContentDetailPage({ params }: PageProps<"/content/[id]">) {
  await showViewerTimes();
  const signed = await me();
  const { id } = await params;
  const db = getDb();
  const detail = loadContentDetail(db, id);
  if (!detail) notFound();
  const outcomes = outcomeSignals(db).get(id);
  const shipped = shippedEvidence(db).get(id);
  const { item, ledger, sources, usage, roster } = detail;
  const decided = item.trust_status !== "imported_unreviewed" && item.approver_id;
  const history = versionLines(db, item, roster);
  const editable = isEditable(item);
  const approved = item.trust_status === "approved_trusted" || item.trust_status === "approved_with_conditions";
  const retired = isRetired(item.trust_status);
  const replacedById = (item.metadata as { replaced_by?: { id?: string } } | null)?.replaced_by?.id;
  const replacedBy = replacedById
    ? (db.select({ id: content_items.content_item_id, title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, replacedById)).get() ?? null)
    : null;
  const verdicts = verdictsFor(db, id);
  // Writer view W2: changes sent from an answer, or an edited copy from Word, wait here for the owner.
  const waiting = retired ? [] : changeRows(db, waitingOnEntry(db, id));
  const verdict = retired ? null : openVerdict(verdicts);
  const due = recheckDue(item);
  const cadence = { months: cadenceMonths(item.domain_tags, item.review_cadence), due: approved ? due : null, overdue: approved && !!due && due < new Date().toISOString() };
  const open = openSuggestions(item);
  const suggestion = [open.topic ? `topic ${topicLabel(open.topic)}` : null, open.lob ? `line of business ${lobLabel(open.lob)}` : null].filter(Boolean).join(", ") || null;
  const typeOptions = (SETTABLE_TYPES as readonly string[]).includes(item.content_type) ? SETTABLE_TYPES.map((t) => ({ value: t, label: typeLabel(t) })) : null;
  // Audit IX-40 and the design plan: one line of facts, each only when it says something.
  // Audit U3-33: type, topics, line of business, use and "also review" live in the side column, so the
  // line keeps what the side column doesn't lead with: who keeps it, how it did and when it was checked.
  const alsoReview = mustAlsoReview(item.domain_tags);
  // D-145: only a super admin is offered Delete.
  const deletable = (await seesSuperAdminEdits()) ? contentDeletePreview(db, id) : null;
  const facts = [
    item.owner_id ? `Owned by ${actorName(item.owner_id, roster)}` : "No owner yet",
    outcomes ? outcomeFact(outcomes) : null,
    shipped ? shippedFact(shipped) : null,
    item.last_reviewed_at ? `Checked ${shortDate(item.last_reviewed_at)}` : null,
  ].filter(Boolean);

  return (
    <PageFrame>
      <PageHeader
        title={
          <span className="line-clamp-2" title={item.title}>
            {item.title}
          </span>
        }
        meta={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <TrustChip status={item.trust_status} by={decided ? actorName(item.approver_id, roster) : null} />
            <span>{facts.join(" · ")}</span>
          </span>
        }
      />
      <EntryNotices item={item} conditions={detail.conditions} replacedBy={replacedBy} verdict={verdict} />
      <DetailPage
        content={
            <ContentEditor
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
              actions={
                <>
                  <SendEntryForReview version={item.version} people={detail.people} create={createItemReviewLink.bind(null, item.content_item_id)} />
                  <TrustDecisionSheet
                    contentItemId={item.content_item_id}
                    title={item.title}
                    trustStatus={item.trust_status}
                    actorName={signed.name}
                    historyCount={ledger.length}
                    checks={beforeApprove(db, item.content_item_id)}
                    action={recordTrustDecision}
                    replace={retired ? undefined : replaceWith.bind(null, item.content_item_id)}
                    find={retired ? undefined : findEntries.bind(null, item.content_item_id)}
                    suggested={verdict ? { ...verdict.suggestion, from: verdict.reviewer } : null}
                  />
                </>
              }
            >
              <ContentPanel item={item} replace={replaceFile(item)} />
            </ContentEditor>
        }
        sections={[
          waiting.length ? { id: "changes", title: "Proposed changes", count: waiting.length, body: <ChangesReview rows={waiting} decide={decideLibraryChange} /> } : null,
          sources.length ? { id: "evidence", title: "Evidence", count: sources.length, body: <EvidenceList sources={sources} /> } : null,
          usage.length ? { id: "usage", title: "Used in this tool", count: usage.length, body: <UsagePanel usage={usage} /> } : null,
          ledger.length || verdicts.length ? { id: "reviews", title: "Reviews", count: ledger.length + verdicts.length, body: <ReviewsPanel ledger={ledger} roster={roster} verdicts={verdicts} /> } : null,
        ].filter((s) => s !== null)}
        empty={emptyLine(sources.length, usage.length, ledger.length + verdicts.length)}
        side={
          <>
          <SideFacts
            item={item}
            roster={roster}
            refine={detail.refine}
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
            recheck={
              signed.role !== "viewer" && item.content_type !== "attachment" && !retired ? (
                <RecheckEditor
                  due={cadence.due?.slice(0, 10) ?? ""}
                  cadence={isEntryCadence(item.review_cadence) ? item.review_cadence : ""}
                  cadences={ENTRY_CADENCES.map((c) => ({ value: c, label: cadenceWords(ENTRY_CADENCE_MONTHS[c]) }))}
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
            unfold={<NotDuplicate keep={keepSeparateEntry.bind(null, item.content_item_id)} />}
            owner={<OwnerPicker ownerName={item.owner_id ? actorName(item.owner_id, roster) : null} people={detail.people} assign={assignOwner.bind(null, item.content_item_id)} suggestion={suggestOwner(db, item)} />}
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
