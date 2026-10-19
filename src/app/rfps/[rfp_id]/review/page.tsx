import { Users } from "lucide-react";
import { FiguresProvider } from "@/components/exhibits/answer-figure";
import { figuresOf } from "@/lib/exhibits/read";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import Link from "next/link";
import { TextLink } from "@/components/tsi/text-link";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { notFound } from "next/navigation";
import { dueInLabel } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { DraftSmeSheet } from "@/components/write/draft-sme-sheet";
import { ReviewLinksPanel } from "@/components/write/review-links-panel";
import { SmeQuestions } from "@/components/write/sme-questions";
import { getDb } from "@/lib/domain/db";
import { reviewPage } from "@/lib/review/review-page";
import { cn } from "@/lib/utils";
import { withdrawReviewLink } from "../drafting/review-link-actions";
import { addRoutePerson } from "@/app/intake/actions";
import { routeChoices } from "@/lib/intake/intake-view";
import { approveQuestionDispatch, changeQuestionDue, changeQuestionExpert, changeQuestionWords, draftQuestion, recordQuestionAnswer } from "./actions";
import { RichBlocks } from "@/components/tsi/rich-text";
import { readableCitations } from "@/components/write/citations";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { DRAFTER_WORDS_LINE } from "@/lib/draft/authorship-words";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { seesSuperAdminEdits } from "@/lib/shell/me";

export const metadata = { title: "Expert questions · Signet" };
export const dynamic = "force-dynamic";

const H3 = "text-meta font-semibold text-muted-foreground";

/**
 * docs/ui/pages/write-sme.md (WO-UI-25). Write › Expert questions: every question on the
 * RFP in one list with dispatch and answer acts, and the reviewer packets view. Stays at
 * /review until the Wave 2 route move (WO-UI-21). Per-answer approval lives in Answers.
 */
export default async function SmeQuestionsPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/review">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  const page = reviewPage(db, rfp_id, query);
  if (!page) notFound();

  if (!page.packets) {
    const { rows, reqs, domains, askTo, roster } = page;
    // A viewer reads the due date; the act would refuse them anyway.
    const canEdit = await seesRfpEdits(db, rfp_id);
    return (
      <SmeQuestions
        rfpId={rfp_id}
        rows={rows}
        nowIso={new Date().toISOString()}
        roster={roster}
        approve={approveQuestionDispatch}
        record={recordQuestionAnswer}
        setDue={canEdit ? changeQuestionDue : undefined}
        reword={canEdit ? changeQuestionWords : undefined}
        expert={canEdit ? { set: changeQuestionExpert, people: routeChoices(db), addPerson: (await seesSuperAdminEdits()) ? addRoutePerson : undefined } : undefined}
        toolbar={
          // The list's one act, at the inline end of its own toolbar (rule 16).
          canEdit && <DraftSmeSheet rfpId={rfp_id} requirements={reqs} domains={domains} askTo={askTo} draft={draftQuestion.bind(null, rfp_id)} link={approveQuestionDispatch.bind(null, rfp_id)} />
        }
      />
    );
  }

  const { fix, reviewers, personId, packet, linkRows, untouched } = page;

  return (
    <FiguresProvider rfpId={rfp_id} figures={figuresOf(db, rfp_id)}>
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @4xl:flex-row">
        {/* No packets yet: no empty column, the note sits above the links instead. */}
        {reviewers.length > 0 && (
          <ul aria-label="Reviewers" className="min-h-0 shrink-0 overflow-y-auto border-border @4xl:w-[360px] @4xl:border-r">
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
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 @2xl:px-6">
          <div className="flex max-w-3xl flex-col gap-6">
            {reviewers.length === 0 && (
              <Card id="packets-h" title="Reviewer packets" bodyClassName="p-4">
                <EmptyState icon={Users} title="No answer has asked for a reviewer yet." body="Answers name the domain reviews they need as they are drafted." />
              </Card>
            )}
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
                  <Card
                    key={entry.response_item.response_item_id}
                    as="div"
                    title={fix(entry.requirement.source_label) ?? `Requirement ${entry.requirement.ordinal + 1}`}
                    actions={
                      <TextLink inline href={`/rfps/${rfp_id}/drafting?requirement=${entry.requirement.requirement_id}`}>
                        Open in Answers
                      </TextLink>
                    }
                    bodyClassName="flex flex-col gap-2 p-4 text-table"
                  >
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
                    <div className="font-reading text-reading text-pretty">
                      <RichBlocks text={readableCitations(entry.response_item.response_text)} blockClassName="mb-3 last:mb-0" />
                    </div>
                    {untouched.has(entry.response_item.response_item_id) && <p className="text-muted-foreground">{DRAFTER_WORDS_LINE}</p>}
                    <h3 className={H3}>Evidence behind it</h3>
                    <ul className="flex flex-col gap-1.5 text-muted-foreground">
                      {entry.evidence.map((line, i) => (
                        // One chip column, so every sentence starts at the same edge; stacked when narrow.
                        <li key={i} className="grid items-baseline gap-x-3 gap-y-1 @2xl:grid-cols-[9.5rem_minmax(0,1fr)]">
                          {line.chip && (
                            <span className="justify-self-start">
                              <GovernanceChip family={line.chip.family} label={line.chip.label} icon={line.chip.icon} />
                            </span>
                          )}
                          <div className={cn("min-w-0 text-pretty", !line.chip && "@2xl:col-start-2")}>
                            {line.text}
                            {line.items && (
                              <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4 marker:text-tertiary">
                                {line.items.map((item, j) => (
                                  <li key={j}>{item}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </li>
                      ))}
                      {entry.evidence.length === 0 && <li>No source was recorded for this answer.</li>}
                    </ul>
                  </Card>
                ))}
              </section>
            )}
            <ReviewLinksPanel rows={linkRows} withdraw={withdrawReviewLink.bind(null, rfp_id)} />
          </div>
        </div>
      </div>
    </div>
    </FiguresProvider>
  );
}
