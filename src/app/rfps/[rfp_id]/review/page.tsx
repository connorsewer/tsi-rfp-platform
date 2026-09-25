import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { DraftSmeSheet } from "@/components/write/draft-sme-sheet";
import { ReviewLinksPanel } from "@/components/write/review-links-panel";
import { SmeQuestions } from "@/components/write/sme-questions";
import { getDb } from "@/lib/domain/db";
import { people, requirements, response_items } from "@/lib/domain/schema";
import { reviewerPacket, reviewersWithPackets } from "@/lib/review/packets";
import { reviewRequestsFor } from "@/lib/review/review-links";
import { ownedDomains } from "@/lib/review/sme";
import { isOpen, smeView } from "@/lib/review/sme-view";
import { SubNav } from "@/components/tsi/sub-nav";
import { cn } from "@/lib/utils";
import { withdrawReviewLink } from "../drafting/review-link-actions";
import { approveQuestionDispatch, changeQuestionDue, draftQuestion, recordQuestionAnswer } from "./actions";
import { me } from "@/lib/shell/me";
import { RichBlocks } from "@/components/tsi/rich-text";
import { labelFixer } from "@/lib/rfp/source-label";
import { readableCitations } from "@/components/write/citations";

export const metadata = { title: "SME questions · TSI RFX" };
export const dynamic = "force-dynamic";

const H3 = "text-meta font-semibold text-muted-foreground";

/** Questions and packets are two views of the same people: one quiet switch, no help line (design audit). */
function ViewToggle({ rfpId, packets, open }: { rfpId: string; packets: boolean; open: number }) {
  const base = `/rfps/${rfpId}/review`;
  return (
    <SubNav
      label="SME views"
      items={[
        { href: base, label: "Questions", count: open > 0 ? open : null, active: !packets },
        { href: `${base}?view=packets`, label: "Reviewer packets", active: packets },
      ]}
    />
  );
}

/**
 * docs/ui/pages/write-sme.md (WO-UI-25). Write › SME questions: every question on the
 * RFP in one list with dispatch and answer acts, and the reviewer packets view. Stays at
 * /review until the Wave 2 route move (WO-UI-21). Per-answer approval lives in Answers.
 */
export default async function SmeQuestionsPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/review">) {
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  const rows = smeView(db, rfp_id);
  const packets = query.view === "packets";
  const open = rows.filter(isOpen).length;

  const fix = labelFixer(db, rfp_id);
  if (!packets) {
    const reqs = db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .orderBy(asc(requirements.ordinal))
      .all()
      .map((r) => ({ id: r.id, label: `${fix(r.label) ?? `Requirement ${r.ordinal + 1}`}: ${r.text.slice(0, 70)}${r.text.length > 70 ? "…" : ""}` }));
    // AE-2: a viewer reads the due date; the act would refuse them anyway.
    const canEdit = (await me()).role !== "viewer";
    const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
    return (
      <SmeQuestions
        rfpId={rfp_id}
        rows={rows}
        nowIso={new Date().toISOString()}
        roster={roster}
        approve={approveQuestionDispatch}
        record={recordQuestionAnswer}
        setDue={canEdit ? changeQuestionDue : undefined}
        toolbar={
          <>
            <ViewToggle rfpId={rfp_id} packets={false} open={open} />
            <div className="ml-auto">
              <DraftSmeSheet rfpId={rfp_id} requirements={reqs} domains={ownedDomains(db)} draft={draftQuestion} />
            </div>
          </>
        }
      />
    );
  }

  const reviewers = reviewersWithPackets(db, rfp_id);
  const personId = query.person ?? reviewers[0]?.person_id;
  const packet = personId ? reviewerPacket(db, rfp_id, personId) : null;
  const answerLabels = new Map(
    db
      .select({ id: response_items.response_item_id, label: requirements.source_label })
      .from(response_items)
      .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
      .where(eq(response_items.rfp_id, rfp_id))
      .all()
      .map((r) => [r.id, fix(r.label) ?? "Answer"] as const),
  );
  const linkRows = reviewRequestsFor(db, rfp_id).map((r) => ({ ...r, answerLabel: r.target_type === "sme_question" ? "Question" : (answerLabels.get(r.target_id) ?? "Library entry") }));

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-3 @min-[640px]:px-6">
        <ViewToggle rfpId={rfp_id} packets open={open} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col @min-[860px]:flex-row">
        {/* No packets yet: no empty column, the note sits above the links instead. */}
        {reviewers.length > 0 && (
          <ul aria-label="Reviewers" className="min-h-0 shrink-0 overflow-y-auto border-border @min-[860px]:w-[360px] @min-[860px]:border-r">
            {reviewers.map((r) => {
              const on = r.person_id === personId;
              return (
                <li key={r.person_id}>
                  <Link
                    href={`/rfps/${rfp_id}/review?view=packets&person=${r.person_id}`}
                    aria-current={on || undefined}
                    className={cn(
                      "flex items-center gap-2 border-b border-border px-4 py-2 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2",
                      on && "row-selected hover:bg-surface-selected",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{r.name}</span>
                      <span className="block truncate text-meta text-muted-foreground">{r.department ?? "No department on file"}</span>
                    </span>
                    <span className="text-meta text-muted-foreground tabular-nums">
                      {r.item_count} {r.item_count === 1 ? "answer" : "answers"}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 @min-[640px]:px-6">
          <div className="flex max-w-3xl flex-col gap-6">
            {reviewers.length === 0 && <p className="text-body text-muted-foreground">No answer has asked for a reviewer yet. Answers name the domain reviews they need as they are drafted.</p>}
            {packet && (
              <section aria-labelledby="packet-h" className="flex flex-col gap-4">
                <div>
                  <h2 id="packet-h" className="text-title-sm font-semibold">
                    {packet.name}
                    {packet.department ? <span className="font-normal text-muted-foreground">, {packet.department}</span> : null}
                  </h2>
                  <p className="text-table text-muted-foreground">
                    {packet.items.length} {packet.items.length === 1 ? "answer" : "answers"} in {[...new Set(packet.items.flatMap((e) => e.matched_domains))].map((d) => label(d)).join(", ")}. {dueInLabel(packet.due_at)}.
                  </p>
                </div>
                {packet.items.map((entry) => (
                  <article key={entry.response_item.response_item_id} className="flex flex-col gap-2 border-t border-border pt-4 text-table">
                    <p className="text-meta text-muted-foreground">{fix(entry.requirement.source_label) ?? `Requirement ${entry.requirement.ordinal + 1}`}</p>
                    <p className="text-pretty">{entry.requirement.requirement_text}</p>
                    <h3 className={H3}>What they&rsquo;re asked to confirm</h3>
                    <ul className="flex list-disc flex-col gap-1 pl-4 marker:text-tertiary">
                      {entry.requested_action.map((a, i) => (
                        <li key={i} className="text-pretty">
                          {/\s/.test(a) ? a : label(a)}
                        </li>
                      ))}
                    </ul>
                    <h3 className={H3}>The answer as it stands, version {entry.response_item.version}</h3>
                    <div className="text-reading text-pretty">
                      <RichBlocks text={readableCitations(entry.response_item.response_text)} blockClassName="mb-3 last:mb-0" />
                    </div>
                    <h3 className={H3}>Evidence behind it</h3>
                    <ul className="flex flex-col gap-0.5 text-muted-foreground">
                      {entry.evidence.map((line, i) => (
                        <li key={i} className="text-pretty">
                          {line}
                        </li>
                      ))}
                      {entry.evidence.length === 0 && <li>No source was recorded for this answer.</li>}
                    </ul>
                    <Link href={`/rfps/${rfp_id}/drafting?requirement=${entry.requirement.requirement_id}`} className="self-start rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring">
                      Open in Answers
                    </Link>
                  </article>
                ))}
              </section>
            )}
            <ReviewLinksPanel rows={linkRows} withdraw={withdrawReviewLink.bind(null, rfp_id)} />
          </div>
        </div>
      </div>
    </div>
  );
}
