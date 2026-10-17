import { ClipboardCheck } from "lucide-react";
import Link from "next/link";
import { ContentEditor } from "@/components/library/detail/content-editor";
import { ContentPanel, TrustChip } from "@/components/library/detail/panels";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { countGrouped } from "@/lib/format/count";
import { fmt, lobText, shortDate, topicLabel, typeLabel } from "@/components/library/labels";
import { ReviewCard, ReviewKeys } from "@/components/library/review-card";
import { getDb } from "@/lib/domain/db";
import { CLEANUP_LABELS, type CleanupFlag } from "@/lib/library/cleanup";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { REVIEW_VIEWS, REVIEW_VIEW_LABELS } from "@/lib/library/review-queue";
import { REVIEW_WINDOW as WINDOW, reviewPage } from "@/lib/library/review-page";
import type { ShippedEvidence } from "@/lib/library/shipped";
import { me } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { EmptyState } from "@/components/tsi/empty-state";
import { Card } from "@/components/tsi/card";
import { PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { TextLink } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { createItemReviewLink, saveContentEdit } from "../[id]/actions";
import { askOwner } from "@/lib/library/owner-suggest";
import { recordReview } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { WhoCan } from "@/components/shell/who-can";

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
  const href = (id: string) => `/content/review?${scope(view, id)}`;

  // One line of facts, and only the ones that aren't at their default. The entry's
  // own page keeps the full grid; here "Approved by: Nobody yet" on every entry is only noise.
  const facts = item
    ? [
        typeLabel(item.content_type),
        item.domain_tags.length ? item.domain_tags.map(topicLabel).join(", ") : null,
        item.line_of_business_tags.some((l) => l !== "OTHER") ? `${lobText(item.line_of_business_tags)} LOB` : null,
        item.usage_count ? `Used ${countGrouped(item.usage_count, "time")}` : null,
        sentLine(queue.evidence.get(item.content_item_id)),
        detail!.sources.length ? countGrouped(detail!.sources.length, "source") : null,
        item.last_reviewed_at ? `Checked ${shortDate(item.last_reviewed_at)}${item.approver_id ? ` by ${actorName(item.approver_id, detail!.roster)}` : ""}` : null,
        detail!.conditions ? "Conditions apply" : null,
        item.metadata?.superseded_by || item.trust_status === "superseded" ? "Replaced by a newer version" : detail!.refine?.duplicate_of ? "Another entry says the same" : null,
        alsoReview.length ? `${alsoReview.join(", ")} also review this topic` : null,
      ].filter(Boolean)
    : [];

  return (
    <div data-bleed className="grid min-h-full @2xl:grid-cols-[352px_minmax(0,1fr)]">
      <aside aria-label="Review queue" className="flex min-h-0 flex-col border-border @max-2xl:border-b @2xl:border-r">
        <PageHeader
          className="px-4 pt-5 pb-3"
          title="To review"
          meta={
            <>
              {view === "sent" ? (
                <>
                  {`${fmt(queue.counts.sent)} sent in bids, most bids first · `}
                  <TextLink href={`/content/review${scope("all") ? `?${scope("all")}` : ""}`}>All {fmt(queue.counts.all)} waiting</TextLink>
                </>
              ) : view === "used" ? (
                <>
                  {`${fmt(queue.counts.used)} of the ${fmt(queue.top)} most used waiting · `}
                  <TextLink href={`/content/review${scope("all") ? `?${scope("all")}` : ""}`}>All {fmt(queue.counts.all)} waiting</TextLink>
                </>
              ) : (
                <>
                  {queue.counts.all ? `${fmt(queue.counts.all)} waiting` : "Nothing waiting"}
                </>
              )}
              {owner && (
                <>
                  {` · owned by ${actorName(owner, names)} · `}
                  <TextLink href={`/content/review${view !== "all" ? `?v=${view}` : ""}`}>Everyone&rsquo;s</TextLink>
                </>
              )}
            </>
          }
          nav={
            <SubNav
              label="Views"
              variant="segmented"
              // "Sent in bids" is a view like the others, not only a count link.
              // Five views don't fit the queue column on one line, so the track wraps.
              className="h-auto flex-wrap [&>a]:h-[calc(var(--control-h)-4px)]"
              items={REVIEW_VIEWS.map((v) => ({
                href: `/content/review${scope(v) ? `?${scope(v)}` : ""}`,
                label: REVIEW_VIEW_LABELS[v],
                count: queue.counts[v],
                active: v === view,
              }))}
            />
          }
        />
        <ol className="min-h-0 flex-1 overflow-y-auto border-t border-border text-table @max-2xl:max-h-64">
          {start > 0 && <li className="px-4 py-2 text-meta text-tertiary">{fmt(start)} before this</li>}
          {shown.map((r) => (
            <li key={r.id}>
              <Link
                href={href(r.id)}
                aria-current={r.id === currentId ? "true" : undefined}
                className={cn("block border-b border-border px-4 py-2 outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2", r.id === currentId && "row-selected")}
              >
                <span className="line-clamp-2" title={r.title}>{r.title}</span>
                <span className="mt-0.5 block text-meta text-muted-foreground">
                  {r.trust === "review_needed" ? "In review" : r.trust === "stale" ? "Stale" : "Unreviewed"}
                  {r.used ? ` · used ${fmt(r.used)}` : ""}
                  {r.heavy ? " · on the used-3x list" : ""}
                  {queue.evidence.has(r.id) ? ` · sent in ${countGrouped(queue.evidence.get(r.id)!.bids, "bid")}` : ""}
                </span>
              </Link>
            </li>
          ))}
          {start + WINDOW < ids.length && <li className="px-4 py-2 text-meta text-tertiary">{fmt(ids.length - start - WINDOW)} more after these</li>}
        </ol>
      </aside>

      <section aria-label="Entry" className="min-w-0 px-4 py-5 @2xl:px-6">
        {!detail || !item ? (
          <EmptyState icon={ClipboardCheck} hue="orchid"
            variant="panel"
            title={queue.counts.all ? "That entry isn't in this queue any more." : "The review queue is clear. Imported, sent back and stale entries land here."}
            action={ids.length ? <TextLink href={href(ids[0])}>Open the first in the queue</TextLink> : <TextLink href="/content">Open the Library</TextLink>}
          />
        ) : (
          <div className="flex max-w-[88ch] flex-col gap-4">
            <header className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-table text-muted-foreground">
                <TrustChip status={item.trust_status} />
                <span className="ml-auto tabular-nums">{at >= 0 ? `${fmt(at + 1)} of ${fmt(ids.length)}` : ""}</span>
                <TextLink href={`/content/${item.content_item_id}`}>Full record</TextLink>
              </div>
              <h2 className="text-title font-semibold text-pretty">{item.title}</h2>
              <p className="text-table text-muted-foreground">{facts.join(" · ")}</p>
              {flags.length > 0 && (
                <p className="text-table">
                  {flags.map((f) => CLEANUP_LABELS[f as CleanupFlag]).join(" · ")}.{" "}
                  <TextLink href={`/content/${item.content_item_id}`}>See what the checks found</TextLink>
                </p>
              )}
            </header>
            {/* D-060: the words can be edited right here; saving writes the next version, as on the entry's page. */}
            <Card id="answer-h" title={item.origin === "document_library" ? "Document" : "Answer"} bodyClassName="px-4 py-4 text-body @2xl:px-5">
              <ContentEditor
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
            </Card>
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
      </section>
      <ReviewKeys prevHref={prev ? href(prev) : null} nextHref={next ? href(next) : null} />
    </div>
  );
}

/** "Sent in 6 bids, 2 won, last Jul 14, 2026": what shipped proposals say about the entry (D-152). */
function sentLine(e: ShippedEvidence | undefined): string | null {
  if (!e) return null;
  return [`Sent in ${countGrouped(e.bids, "bid")}`, e.won ? `${fmt(e.won)} won` : null, e.last_shipped ? `last ${shortDate(e.last_shipped)}` : null].filter(Boolean).join(", ");
}
