import Link from "next/link";
import { ContentEditor } from "@/components/library/detail/content-editor";
import { ContentPanel, SevenQuestions, TrustChip } from "@/components/library/detail/panels";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { fmt, lobText, plural, topicLabel, typeLabel } from "@/components/library/labels";
import { ReviewCard, ReviewKeys } from "@/components/library/review-card";
import { getDb } from "@/lib/domain/db";
import { CLEANUP_LABELS, type CleanupFlag } from "@/lib/library/cleanup";
import { loadContentDetail } from "@/lib/library/detail";
import { beforeApprove } from "@/lib/library/before-approve";
import { BeforeApproveBlock } from "@/components/library/before-approve";
import { REVIEW_VIEWS, REVIEW_VIEW_LABELS, isReviewView, reviewQueue } from "@/lib/library/review-queue";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { saveContentEdit } from "../[id]/actions";
import { recordReview } from "./actions";

export const metadata = { title: "Review · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/** Rows the queue column lists around the open card; the rest are counted. */
const WINDOW = 60;

/**
 * D-049 (audit L-01, L-02), docs/ui/pages/content-review.md. The queue on the left, one entry
 * on the right with the decision under it. Record and next opens the following entry; the
 * toast carries Undo. J and K move through the queue; 1 to 6 pick a decision.
 */
export default async function ReviewPage({ searchParams }: PageProps<"/content/review">) {
  const sp = await searchParams;
  const view = isReviewView(sp.v) ? sp.v : "all";
  const db = getDb();
  const queue = reviewQueue(db, view);
  const ids = queue.rows.map((r) => r.id);
  const requested = typeof sp.id === "string" ? sp.id : null;
  const at = requested ? ids.indexOf(requested) : 0;
  const currentId = requested ?? ids[0] ?? null;
  const detail = currentId ? loadContentDetail(db, currentId) : null;
  const start = Math.max(0, (at < 0 ? 0 : at) - 10);
  const shown = queue.rows.slice(start, start + WINDOW);
  const href = (id: string) => `/content/review?${new URLSearchParams({ ...(view !== "all" ? { v: view } : {}), id }).toString()}`;
  const next = at >= 0 ? (ids[at + 1] ?? null) : (ids[0] ?? null);
  const prev = at > 0 ? ids[at - 1] : null;

  const item = detail?.item;
  const checks = item ? beforeApprove(db, item.content_item_id) : null;
  const flags = item ? (queue.rows[at]?.cleanup ?? []) : [];
  const facts = item
    ? [
        typeLabel(item.content_type),
        item.domain_tags.length ? item.domain_tags.map(topicLabel).join(", ") : "No topic",
        item.line_of_business_tags.length ? lobText(item.line_of_business_tags) : "Any LOB",
        item.usage_count ? `Used ${plural(item.usage_count, "time")}` : null,
      ].filter(Boolean)
    : [];

  return (
    <div data-bleed className="grid min-h-full grid-cols-[320px_minmax(0,1fr)]">
      <aside aria-label="Review queue" className="flex min-h-0 flex-col border-r border-border">
        <div className="px-4 pt-4 pb-3">
          <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">Review</h1>
          <p className="mt-0.5 text-[13px] text-muted-foreground">{queue.counts.all ? `${fmt(queue.counts.all)} waiting` : "Nothing waiting"}</p>
          <nav aria-label="Views" className="mt-3 flex flex-wrap gap-1">
            {REVIEW_VIEWS.map((v) => (
              <Link
                key={v}
                href={v === "all" ? "/content/review" : `/content/review?v=${v}`}
                aria-current={v === view ? "page" : undefined}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-sm border px-2 text-[13px] whitespace-nowrap",
                  v === view ? "border-foreground font-medium shadow-[inset_0_0_0_1px_var(--text)]" : "border-border text-muted-foreground hover:bg-surface-hover",
                )}
              >
                {REVIEW_VIEW_LABELS[v]} <span className="tabular-nums">{fmt(queue.counts[v])}</span>
              </Link>
            ))}
          </nav>
        </div>
        <ol className="min-h-0 flex-1 overflow-y-auto border-t border-border text-[13px]">
          {start > 0 && <li className="px-4 py-2 text-xs text-tertiary">{fmt(start)} before this</li>}
          {shown.map((r) => (
            <li key={r.id}>
              <Link
                href={href(r.id)}
                aria-current={r.id === currentId ? "true" : undefined}
                className={cn("block border-b border-border px-4 py-2 hover:bg-surface-hover", r.id === currentId && "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)]")}
              >
                <span className="line-clamp-2 leading-[18px]">{r.title}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {r.trust === "review_needed" ? "Sent back" : r.trust === "stale" ? "Stale" : "Not reviewed yet"}
                  {r.used ? ` · used ${fmt(r.used)}` : ""}
                  {r.heavy ? " · on the used-3x list" : ""}
                </span>
              </Link>
            </li>
          ))}
          {start + WINDOW < ids.length && <li className="px-4 py-2 text-xs text-tertiary">{fmt(ids.length - start - WINDOW)} more after these</li>}
        </ol>
      </aside>

      <section aria-label="Entry" className="min-w-0 px-6 py-4">
        {!detail || !item ? (
          <div className="mt-6 rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
            <p className="text-sm">{queue.counts.all ? "That entry isn't in this queue any more." : "The review queue is clear."}</p>
            <Link href="/content" className="mt-2 inline-block text-[13px] text-link hover:underline">
              Open the Library
            </Link>
          </div>
        ) : (
          <div className="flex max-w-[88ch] flex-col gap-4">
            <header className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
                <TrustChip status={item.trust_status} />
                <span>{facts.join(" · ")}</span>
                <span className="ml-auto tabular-nums">{at >= 0 ? `${fmt(at + 1)} of ${fmt(ids.length)}` : ""}</span>
              </div>
              <h2 className="text-lg leading-6 font-semibold tracking-[-0.005em] text-pretty">{item.title}</h2>
              {flags.length > 0 && (
                <p className="text-[13px] text-gov-amber">
                  {flags.map((f) => CLEANUP_LABELS[f as CleanupFlag]).join(" · ")}.{" "}
                  <Link href={`/content/${item.content_item_id}`} className="text-link hover:underline">
                    See what the checks found
                  </Link>
                </p>
              )}
            </header>
            <SevenQuestions detail={detail} />
            {/* D-058: the words can be edited right here; saving writes the next version, as on the entry's page. */}
            <div className="rounded-md border border-border bg-surface px-5 py-4 text-[14px] leading-6">
              <ContentEditor
                key={`${item.content_item_id}:${item.version}`}
                title={item.title}
                body={item.content_text_or_reference}
                version={item.version}
                approved={item.trust_status === "approved_trusted" || item.trust_status === "approved_with_conditions"}
                editable={isEditable(item)}
                history={versionLines(db, item, detail.roster)}
                save={saveContentEdit.bind(null, item.content_item_id)}
                wordHref={`/content/${item.content_item_id}/word`}
              >
                <ContentPanel item={item} />
              </ContentEditor>
            </div>
            {checks && <BeforeApproveBlock checks={checks} quiet />}
            <ReviewCard
              key={item.content_item_id}
              blocking={!!checks?.blocking}
              id={item.content_item_id}
              title={item.title}
              nextHref={next ? href(next) : null}
              actorName={actorName(DEMO_ACTOR_ID)}
              record={recordReview}
            />
          </div>
        )}
      </section>
      <ReviewKeys prevHref={prev ? href(prev) : null} nextHref={next ? href(next) : null} />
    </div>
  );
}
