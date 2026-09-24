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
import { cn } from "@/lib/utils";
import { withdrawReviewLink } from "../drafting/review-link-actions";
import { approveQuestionDispatch, draftQuestion, recordQuestionAnswer } from "./actions";
import { RichBlocks } from "@/components/tsi/rich-text";
import { readableCitations } from "@/components/write/citations";

export const metadata = { title: "SME questions · TSI RFX" };
export const dynamic = "force-dynamic";

const H3 = "text-xs font-medium text-muted-foreground";

function ViewToggle({ rfpId, packets, open }: { rfpId: string; packets: boolean; open: number }) {
  const base = `/rfps/${rfpId}/review`;
  const tab = (on: boolean) =>
    cn("inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-[13px] outline-offset-1 focus-visible:outline-2 focus-visible:outline-focus", on ? "bg-surface font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground");
  return (
    <nav aria-label="SME views" className="inline-flex items-center gap-0.5 rounded-md bg-surface-subtle p-0.5">
      <Link href={base} aria-current={!packets ? "page" : undefined} className={tab(!packets)}>
        Questions {open > 0 && <span className="text-tertiary tabular-nums">{open}</span>}
      </Link>
      <Link href={`${base}?view=packets`} aria-current={packets ? "page" : undefined} className={tab(packets)}>
        Reviewer packets
      </Link>
    </nav>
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

  if (!packets) {
    const reqs = db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .orderBy(asc(requirements.ordinal))
      .all()
      .map((r) => ({ id: r.id, label: `${r.label ?? `Requirement ${r.ordinal + 1}`}: ${r.text.slice(0, 70)}${r.text.length > 70 ? "…" : ""}` }));
    const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
    return (
      <SmeQuestions
        rfpId={rfp_id}
        rows={rows}
        nowIso={new Date().toISOString()}
        roster={roster}
        approve={approveQuestionDispatch}
        record={recordQuestionAnswer}
        toolbar={
          <>
            <ViewToggle rfpId={rfp_id} packets={false} open={open} />
            <p className="text-[13px] text-muted-foreground">Nothing here sends. Approving makes a link the expert answers from, and their answer comes back here.</p>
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
      .map((r) => [r.id, r.label ?? "Answer"] as const),
  );
  const linkRows = reviewRequestsFor(db, rfp_id).map((r) => ({ ...r, answerLabel: r.target_type === "sme_question" ? "Question" : (answerLabels.get(r.target_id) ?? "Library item") }));

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-6 pt-4 pb-3">
        <ViewToggle rfpId={rfp_id} packets open={open} />
        <p className="text-[13px] text-muted-foreground">What each reviewer is asked to confirm, and only that (BR-016).</p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col @min-[860px]:flex-row">
        <ul aria-label="Reviewers" className="min-h-0 shrink-0 overflow-y-auto border-border @min-[860px]:w-[360px] @min-[860px]:border-r">
          {reviewers.length === 0 && <li className="px-4 py-6 text-[13px] text-muted-foreground">No answer has asked for a reviewer yet. Answers name the domain reviews they need as they are drafted.</li>}
          {reviewers.map((r) => {
            const on = r.person_id === personId;
            return (
              <li key={r.person_id}>
                <Link
                  href={`/rfps/${rfp_id}/review?view=packets&person=${r.person_id}`}
                  aria-current={on || undefined}
                  className={cn(
                    "flex items-center gap-2 border-b border-border px-4 py-2 text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
                    on ? "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)]" : "hover:bg-surface-hover",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{r.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{r.department ?? "No department on file"}</span>
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {r.item_count} {r.item_count === 1 ? "answer" : "answers"}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <div className="flex max-w-[68ch] flex-col gap-5">
            {packet && (
              <section aria-labelledby="packet-h" className="flex flex-col gap-4">
                <div>
                  <h2 id="packet-h" className="text-[15px] font-semibold">
                    {packet.name}
                    {packet.department ? <span className="font-normal text-muted-foreground">, {packet.department}</span> : null}
                  </h2>
                  <p className="text-[13px] text-muted-foreground">
                    {packet.items.length} {packet.items.length === 1 ? "answer" : "answers"} in {[...new Set(packet.items.flatMap((e) => e.matched_domains))].map((d) => label(d)).join(", ")}. {dueInLabel(packet.due_at)}.
                  </p>
                </div>
                {packet.items.map((entry) => (
                  <article key={entry.response_item.response_item_id} className="flex flex-col gap-2 border-t border-border pt-4 text-[13px]">
                    <p className="text-xs text-muted-foreground">{entry.requirement.source_label ?? `Requirement ${entry.requirement.ordinal + 1}`}</p>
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
                    <div className="text-[15px] leading-6 text-pretty">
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
                    <Link href={`/rfps/${rfp_id}/drafting?requirement=${entry.requirement.requirement_id}`} className="self-start text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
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
