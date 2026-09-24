import { notFound } from "next/navigation";
import { DetailTabs } from "@/components/library/detail/detail-tabs";
import { ContentPanel, EvidenceList, ReviewsPanel, SevenQuestions, SideFacts, TrustChip, UsagePanel } from "@/components/library/detail/panels";
import { OwnerPicker } from "@/components/library/detail/owner-picker";
import { NotDuplicate } from "@/components/library/detail/not-duplicate";
import { TrustDecisionSheet } from "@/components/library/detail/trust-decision-sheet";
import { ContentEditor, SendEntryForReview } from "@/components/library/detail/content-editor";
import { isEditable, versionLines } from "@/components/library/detail/version-lines";
import { lobText, plural, topicLabel, typeLabel } from "@/components/library/labels";
import { getDb } from "@/lib/domain/db";
import { loadContentDetail } from "@/lib/library/detail";
import { beforeApprove } from "@/lib/library/before-approve";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { suggestOwner } from "@/lib/library/owner-suggest";
import { assignOwner, createItemReviewLink, keepSeparateEntry, recordTrustDecision, saveContentEdit } from "./actions";
import { outcomeSignals, type OutcomeSignal } from "@/lib/outcomes/outcomes";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps<"/content/[id]">) {
  const { id } = await params;
  const item = loadContentDetail(getDb(), id)?.item;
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

/** WO-UI-11, docs/ui/pages/content-detail.md. */
export default async function ContentDetailPage({ params }: PageProps<"/content/[id]">) {
  const { id } = await params;
  const db = getDb();
  const detail = loadContentDetail(db, id);
  if (!detail) notFound();
  const outcomes = outcomeSignals(db).get(id);
  const { item, ledger, sources, usage, roster } = detail;
  const decided = item.trust_status !== "imported_unreviewed" && item.approver_id;
  const history = versionLines(db, item, roster);
  const editable = isEditable(item);
  const facts = [
    typeLabel(item.content_type),
    item.domain_tags.length ? item.domain_tags.map(topicLabel).join(", ") : "No topic",
    item.line_of_business_tags.length ? `${lobText(item.line_of_business_tags)}${item.line_of_business_tags.length <= 3 ? " LOB" : ""}` : "Any LOB",
    item.usage_count ? `Used ${plural(item.usage_count, "time")}` : null,
    outcomes ? outcomeFact(outcomes) : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <TrustChip status={item.trust_status} by={decided ? actorName(item.approver_id, roster) : null} />
          <span>{facts.join(" · ")}</span>
        </div>
        <h1 className="line-clamp-2 max-w-[80ch] text-lg leading-6 font-semibold tracking-[-0.005em]" title={item.title}>
          {item.title}
        </h1>
      </header>
      <SevenQuestions detail={detail} />
      <DetailTabs
        counts={{ evidence: sources.length, usage: usage.length, reviews: ledger.length }}
        actions={
          <>
          <SendEntryForReview version={item.version} people={detail.people} create={createItemReviewLink.bind(null, item.content_item_id)} />
          <TrustDecisionSheet
            contentItemId={item.content_item_id}
            title={item.title}
            trustStatus={item.trust_status}
            actorName={actorName(DEMO_ACTOR_ID)}
            historyCount={ledger.length}
            checks={beforeApprove(db, item.content_item_id)}
            action={recordTrustDecision}
          />
          </>
        }
        panels={{
          content: (
            <ContentEditor
              title={item.title}
              body={item.content_text_or_reference}
              version={item.version}
              approved={item.trust_status === "approved_trusted" || item.trust_status === "approved_with_conditions"}
              editable={editable}
              history={history}
              save={saveContentEdit.bind(null, item.content_item_id)}
              wordHref={`/content/${item.content_item_id}/word`}
            >
              <ContentPanel item={item} />
            </ContentEditor>
          ),
          evidence: <EvidenceList sources={sources} />,
          usage: <UsagePanel usage={usage} usageCount={item.usage_count} lastUsed={item.last_used_at} />,
          reviews: <ReviewsPanel ledger={ledger} roster={roster} />,
        }}
        side={
          <SideFacts
            item={item}
            roster={roster}
            refine={detail.refine}
            unfold={<NotDuplicate keep={keepSeparateEntry.bind(null, item.content_item_id)} />}
            owner={<OwnerPicker ownerName={item.owner_id ? actorName(item.owner_id, roster) : null} people={detail.people} assign={assignOwner.bind(null, item.content_item_id)} suggestion={suggestOwner(db, item)} />}
          />
        }
      />
    </div>
  );
}
