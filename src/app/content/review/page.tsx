import { ClipboardCheck } from "lucide-react";
import { ContentEditor } from "@/components/library/detail/content-editor";
import { ContentPanel, TrustChip } from "@/components/library/detail/panels";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { countGrouped } from "@/lib/format/count";
import { fmt, lobText, reviewTeams, shortDate, topicLabel, typeLabel } from "@/components/library/labels";
import { ReviewViews } from "@/components/library/review-views";
import { ReviewCard, ReviewKeys } from "@/components/library/review-card";
import { getDb } from "@/lib/domain/db";
import { CLEANUP_LABELS, type CleanupFlag } from "@/lib/library/cleanup";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { REVIEW_VIEWS, REVIEW_VIEW_LABELS } from "@/lib/library/review-queue";
import { REVIEW_COUNT_WORDS, reviewCount } from "@/lib/library/progress";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { REVIEW_WINDOW as WINDOW, reviewPage } from "@/lib/library/review-page";
import type { ShippedEvidence } from "@/lib/library/shipped";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { EmptyState } from "@/components/tsi/empty-state";
import { Card } from "@/components/tsi/card";
import { PageHeader } from "@/components/tsi/page-header";
import { QueueRow, Workbench, WorkbenchHead, WorkbenchPane, WorkbenchStep } from "@/components/tsi/workbench";
import { WorkbenchFold } from "@/components/tsi/workbench-fold";
import { BenchFootSlot } from "@/components/tsi/bench-foot";
import { TextLink } from "@/components/tsi/text-link";
import { createItemReviewLink, saveContentEdit } from "../[id]/actions";
import { askOwner } from "@/lib/library/owner-suggest";
import { recordReview } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";
import { sentSinceCached, usedOf } from "@/lib/library/used";
import { EntryTitle } from "@/components/library/entry-title";
import { LibraryDownloadItems } from "@/components/library/library-downloads";
import { SentBeforeBand } from "@/components/library/sent-before-batch";
import { lastSentBeforeBatch, SENT_BEFORE_NOTE, sentBeforeBatch } from "@/lib/library/sent-before-batch";
import { bidDay } from "@/lib/library/sent-before-words";

export const metadata = { title: "Review · Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-049, docs/ui/pages/content-review.md. The queue on the left, one entry
 * on the right with the decision under it. Recording opens the following entry; the
 * toast carries Undo. J and K move through the queue; 1 to 6 pick a decision. D-155: an entry that
 * went out in shipped bids says so, and `owner` narrows the queue to one owner's batch.
 */
export default async function ReviewPage({ searchParams }: PageProps<"/content/review">) {
  await showViewerTimes();
  const signed = await me();
  // A viewer reads the queue; editing and the decision are a writer's.
  const canWrite = signed.role !== "viewer";
  const sp = await searchParams;
  const db = getDb();
  const { view, owner, queue, names, ids, at, currentId, detail, start, shown, next, prev, item, checks, flags, alsoReview } = reviewPage(db, sp);
  const scope = (v: string, id?: string) => new URLSearchParams({ ...(v !== "all" ? { v } : {}), ...(owner ? { owner } : {}), ...(id ? { id } : {}) }).toString();
  // Rule 7: a view that only repeats All ("Most used" is a sort) or holds nothing is not offered, unless it is the one open.
  const shownViews = REVIEW_VIEWS.filter((v) => v === view || v === "all" || (queue.counts[v] > 0 && !(v === "used" && queue.counts.used >= queue.counts.all)));
  const href = (id: string) => `/content/review?${scope(view, id)}`;
  // D-378 PR 2: the Sent before view carries one owner's batch to confirm at once.
  const batch = view === "sent" ? sentBeforeBatch(db, { owner: owner ?? undefined, proven: queue.proven }) : null;
  const bidsOf = new Map(batch ? [...batch.ready, ...batch.read_first].map((i) => [i.id, i.bids] as const) : []);
  const last = batch ? lastSentBeforeBatch(db) : null;
  const ownerName = (id: string) => (id === "none" ? "No owner" : actorName(id, names));
  const batchOwners = batch
    ? [
        { value: "all", label: `Everyone · ${fmt([...batch.per_owner.values()].reduce((a, b) => a + b, 0))}`, href: "/content/review?v=sent" },
        ...[...batch.per_owner]
          .sort((a, b) => Number(a[0] === "none") - Number(b[0] === "none") || b[1] - a[1] || ownerName(a[0]).localeCompare(ownerName(b[0])))
          .map(([id, n]) => ({ value: id, label: `${ownerName(id)} · ${fmt(n)}`, href: `/content/review?v=sent&owner=${encodeURIComponent(id)}` })),
        // The owner asked for stays choosable when nothing of theirs is left.
        ...(owner && !batch.per_owner.has(owner) ? [{ value: owner, label: `${ownerName(owner)} · 0`, href: `/content/review?v=sent&owner=${encodeURIComponent(owner)}` }] : []),
      ]
    : [];
  // The one library review count, the same number as the tab; an owner's batch counts only theirs.
  const total = owner ? queue.counts.all : libraryReviewProgress(db).toReview;
  // The rows leave Unreviewed unsaid (rule 7), so each view's count line says it once, counting that view's own rows.
  // "Unreviewed" (first) and "Sent back or stale" (returned) need no line: the view's name says it.
  const notYet = view === "first" || view === "returned" || view === "sent" ? 0 : queue.rows.filter((r) => r.trust !== "review_needed" && r.trust !== "stale").length;
  const notYetLine = notYet > 0 && (
    // D-357 (X-27): the trust state's one word, as the Library and Library used say it.
    <span>{` · ${fmt(notYet)} unreviewed`}</span>
  );

  // One line of facts, and only the ones that aren't at their default. The entry's
  // own page keeps the full grid; here "Approved by: Nobody yet" on every entry is only noise.
  const used = item ? usedOf(item, sentSinceCached(db).get(item.content_item_id)).total : 0;
  const facts = item
    ? [
        typeLabel(item.content_type),
        item.domain_tags.length ? item.domain_tags.map(topicLabel).join(", ") : null,
        item.line_of_business_tags.some((l) => l !== "OTHER") ? `${lobText(item.line_of_business_tags)} LOB` : null,
        used ? `${fmt(used)} used` : null,
        sentLine(queue.evidence.get(item.content_item_id)),
        detail!.sources.length ? countGrouped(detail!.sources.length, "source") : null,
        item.last_reviewed_at ? `Checked ${shortDate(item.last_reviewed_at)}${item.approver_id ? ` by ${actorName(item.approver_id, detail!.roster)}` : ""}` : null,
        detail!.conditions ? "Conditions apply" : null,
        item.metadata?.superseded_by || item.trust_status === "superseded" ? "Replaced by a newer version" : detail!.refine?.duplicate_of ? "Another entry says the same" : null,
        alsoReview.length ? `${new Intl.ListFormat("en", { type: "conjunction" }).format(reviewTeams(alsoReview))} also ${alsoReview.length === 1 ? "reviews" : "review"} this topic` : null,
      ].filter(Boolean)
    : [];

  return (
    <Workbench
      narrow="stack"
      listLabel="Review queue"
      detailLabel="Entry"
      after={<ReviewKeys prevHref={prev ? href(prev) : null} nextHref={next ? href(next) : null} />}
      list={
        <>
        <PageHeader
          className="px-(--gutter) pt-5 pb-3"
          title="To review"
          more={<LibraryDownloadItems tab="review" query={scope(view)} />}
          meta={
            <>
              {view === "sent" ? (
                <>
                  {`${fmt(queue.counts.sent)} sent before, most bids first · `}
                  <TextLink href={`/content/review${scope("all") ? `?${scope("all")}` : ""}`}>All {reviewCount(total, "toReview")}</TextLink>
                  {notYetLine}
                </>
              ) : view === "used" ? (
                <>
                  {`${fmt(queue.counts.used)} of the ${fmt(queue.top)} most used ${REVIEW_COUNT_WORDS.toReview} · `}
                  <TextLink href={`/content/review${scope("all") ? `?${scope("all")}` : ""}`}>All {reviewCount(total, "toReview")}</TextLink>
                  {notYetLine}
                </>
              ) : (
                <>
                  {total ? reviewCount(total, "toReview") : "Nothing to review"}
                  {notYetLine}
                </>
              )}
              {owner && view !== "sent" && (
                <>
                  {` · owned by ${actorName(owner, names)} · `}
                  <TextLink href={`/content/review${view !== "all" ? `?v=${view}` : ""}`}>Everyone&rsquo;s</TextLink>
                </>
              )}
            </>
          }
          nav={
            shownViews.length > 1 && <ReviewViews
              value={view}
              options={shownViews.map((v) => ({ value: v, label: v === "all" ? "All entries" : `${REVIEW_VIEW_LABELS[v]} · ${fmt(queue.counts[v])}`, href: `/content/review${scope(v) ? `?${scope(v)}` : ""}` }))}
            />
          }
        />
        {batch && (
          <SentBeforeBand
            owner={{ value: owner ?? "all", name: owner ? ownerName(owner) : null, mine: !!owner && owner === signed.personId, none: owner === "none" }}
            owners={batchOwners}
            ready={batch.ready}
            readFirst={batch.read_first}
            max={batch.max}
            note={SENT_BEFORE_NOTE}
            viewer={signed.name}
            last={last ? { batch_id: last.batch_id, who: actorName(last.actor_id, names), entries: last.entries, at: last.at } : null}
            canWrite={canWrite}
          />
        )}
        {/* On a phone the open entry comes first: the queue folds to one line, and folds again on each entry. D-357 (L-27): the
            count is said in the count line and the step line ("1 of 76"), so neither the select's All nor the fold repeats it. */}
        <WorkbenchFold key={currentId ?? "none"} fold={!!item && !!detail}>
        <ol className="min-h-0 flex-1 overflow-y-auto border-t border-border @max-3xl/bench:max-h-64">
          {start > 0 && <li className="px-(--gutter) py-2 text-meta text-tertiary">{fmt(start)} before this</li>}
          {shown.map((r) => (
            <li key={r.id}>
              <QueueRow
                href={href(r.id)}
                selected={r.id === currentId}
                title={<EntryTitle title={r.title} />}
                titleAttr={r.title}
                titleClassName="line-clamp-2"
                // Rule 7: most of the queue is unreviewed, which the count line says once; a row marks only In review and Stale.
                meta={[
                  r.trust === "review_needed" ? "In review" : r.trust === "stale" ? "Stale" : null,
                  r.used ? `${fmt(r.used)} used` : null,
                  r.heavy ? "on the used-3x list" : null,
                  queue.proven.has(r.id)
                    ? `sent before in ${countGrouped(queue.proven.get(r.id)!.bids, "bid")} · last ${bidDay(queue.proven.get(r.id)!.last, false)}`
                    : queue.evidence.has(r.id)
                      ? `sent in ${countGrouped(queue.evidence.get(r.id)!.bids, "bid")}`
                      : null,
                ].filter(Boolean).join(" · ") || undefined}
              />
            </li>
          ))}
          {start + WINDOW < ids.length && <li className="px-(--gutter) py-2 text-meta text-tertiary">{fmt(ids.length - start - WINDOW)} more after these</li>}
        </ol>
        </WorkbenchFold>
        </>
      }
    >
      <WorkbenchPane stack>
        {!detail || !item ? (
          <EmptyState icon={ClipboardCheck} hue="orchid"
            variant="panel"
            title={queue.counts.all ? "That entry is not in this queue any more." : "The review queue is clear. Imported, sent back and stale entries show here."}
            action={ids.length ? <TextLink href={href(ids[0])}>Open the first in the queue</TextLink> : <TextLink href="/content">Open the Library</TextLink>}
          />
        ) : (
          <div className="flex max-w-[88ch] flex-col gap-4">
            <header className="flex flex-col gap-1.5">
              <WorkbenchStep label="To review" at={Math.max(at, 0)} count={at >= 0 ? ids.length : 1} prev={prev ? { href: href(prev) } : null} next={next ? { href: href(next) } : null} />
              <WorkbenchHead
                title={<EntryTitle title={item.title} />}
                aside={<TextLink href={`/content/${item.content_item_id}`} className="pointer-coarse:after:hidden">Full record</TextLink>}
                meta={
                  <>
                    <TrustChip status={item.trust_status} sent={queue.proven.get(item.content_item_id)} />
                    <span className="min-w-0 text-pretty">{facts.join(" · ")}</span>
                  </>
                }
              />
              {flags.length > 0 && (
                <p className="text-table">
                  {flags.map((f) => CLEANUP_LABELS[f as CleanupFlag]).join(" · ")}.{" "}
                  <TextLink inline href={`/content/${item.content_item_id}`}>See what the checks found</TextLink>
                </p>
              )}
            </header>
            {bidsOf.has(item.content_item_id) && (
              <section aria-label="Sent word for word in" className="flex flex-col gap-1.5">
                <h3 className="text-table font-semibold">Sent word for word in</h3>
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border text-table">
                  {bidsOf.get(item.content_item_id)!.map((b) => (
                    <li key={`${b.name}:${b.at}`} className="flex flex-wrap justify-between gap-x-3 px-3 py-1.5">
                      <span className="min-w-0">{b.name}</span>
                      <span className="text-meta text-muted-foreground">{bidDay(b.at)}{b.won ? " · Won" : ""}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {/* D-060: the words can be edited right here; saving writes the next version, as on the entry's page. */}
            <ContentEditor
                card={{ id: "answer-h", title: item.origin === "document_library" ? "Document" : "Answer", bodyClassName: "px-4 py-4 text-body @2xl:px-5" }}
                key={`${item.content_item_id}:${item.version}`}
                title={item.title}
                body={item.content_text_or_reference}
                version={item.version}
                approved={item.trust_status === "approved_trusted" || item.trust_status === "approved_with_conditions"}
                editable={canWrite && isEditable(item)}
                history={versionLines(db, item, detail.roster)}
                save={saveContentEdit.bind(null, item.content_item_id)}
                wordHref={`/content/${item.content_item_id}/word`}
                review={canWrite ? { people: detail.people, create: createItemReviewLink.bind(null, item.content_item_id), owner: askOwner(item.owner_id, signed.personId, detail.roster) } : undefined}
              >
                <ContentPanel item={item} />
            </ContentEditor>
            <Card id="decide-h" title="Trust decision" bodyClassName="flex flex-col gap-4 px-4 py-4 @2xl:px-5">
              {checks && <BeforeApproveBlock checks={checks} quiet />}
              {canWrite ? (
                <ReviewCard
                  key={item.content_item_id}
                  blocking={!!checks?.blocking}
                  id={item.content_item_id}
                  title={item.title}
                  nextHref={next ? href(next) : null}
                  actorName={signed.name}
                  record={recordReview}
                />
              ) : (
                <WhoCan action="app/content/review/actions.ts recordReview" act="record a trust decision" />
              )}
            </Card>
          </div>
        )}
      </WorkbenchPane>
      <BenchFootSlot />
    </Workbench>
  );
}

/** "Sent in 6 bids, 2 won, last Jul 14, 2026": what shipped proposals say about the entry (D-152). */
function sentLine(e: ShippedEvidence | undefined): string | null {
  if (!e) return null;
  return [`Sent in ${countGrouped(e.bids, "bid")}`, e.won ? `${fmt(e.won)} won` : null, e.last_shipped ? `last ${shortDate(e.last_shipped)}` : null].filter(Boolean).join(", ");
}
