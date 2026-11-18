import { Users } from "lucide-react";
import { FiguresProvider } from "@/components/exhibits/answer-figure";
import { figuresOf } from "@/lib/exhibits/read";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { QueueRow, Workbench, WorkbenchHead } from "@/components/tsi/workbench";
import { ListToolbar } from "@/components/tsi/list-toolbar";
import { TextLink } from "@/components/tsi/text-link";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { notFound } from "next/navigation";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { monthDay } from "@/lib/format/date";
import { rfpAsksLive } from "@/lib/rfp/asks-live";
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
import { approveQuestionDispatch, sendQuestionsToExpert, changeQuestionDue, changeQuestionExpert, changeQuestionWords, draftQuestion, recordQuestionAnswer, setQuestionStatements } from "./actions";
import { RichBlocks } from "@/components/tsi/rich-text";
import { readableCitations } from "@/components/write/citations";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { DRAFTER_WORDS_LINE } from "@/lib/draft/authorship-words";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { rowsAsWords } from "@/lib/text/rich";

export const metadata = { title: "Expert questions · Signet" };
export const dynamic = "force-dynamic";

const H3 = "text-meta font-semibold text-muted-foreground";

/**
 * docs/ui/pages/write-sme.md (WO-UI-25). Write › Expert questions: every question on the
 * RFP in one list with dispatch and answer acts, and the reviewer packets view. Stays at
 * /review until the Wave 2 route move (WO-UI-21). Per-answer approval lives in Answers.
 */
/** A packet's due words; past the RFP's deadline (D-332) its date only, never "late". */
function packetDue(due: string | null, live: boolean): string {
  const state = deadlineState(due, null);
  if (!state) return "No due date";
  return state.kind === "late" && !live ? `Was due ${monthDay(due!)}` : state.words;
}

export default async function SmeQuestionsPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/review">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const query = (await searchParams) as Record<string, string | undefined>;
  const db = getDb();
  const page = reviewPage(db, rfp_id, query);
  if (!page) notFound();

  // A viewer reads the due date; the act would refuse them anyway.
  const canEdit = await seesRfpEdits(db, rfp_id);
  // The tab's one act, the same menu on both tabs: a question, a review of an answer, or a document.
  const ask = canEdit && <DraftSmeSheet rfpId={rfp_id} requirements={page.reqs} domains={page.domains} askTo={page.askTo} chosenTo={page.chosenTo} draft={draftQuestion.bind(null, rfp_id)} link={approveQuestionDispatch.bind(null, rfp_id)} />;
  if (!page.packets) {
    const { rows, roster } = page;
    const now = new Date();
    return (
      <SmeQuestions
        rfpId={rfp_id}
        rows={rows}
        nowIso={now.toISOString()}
        live={rfpAsksLive(db, rfp_id, now)}
        roster={roster}
        approve={approveQuestionDispatch}
        sendAll={canEdit ? sendQuestionsToExpert : undefined}
        record={recordQuestionAnswer}
        setDue={canEdit ? changeQuestionDue : undefined}
        reword={canEdit ? changeQuestionWords : undefined}
        statements={canEdit ? setQuestionStatements : undefined}
        expert={canEdit ? { set: changeQuestionExpert, people: routeChoices(db), addPerson: (await seesSuperAdminEdits()) ? addRoutePerson : undefined } : undefined}
        // The list's one act, at the inline end of its own toolbar (rule 16).
        toolbar={ask}
      />
    );
  }

  const { fix, reviewers, personId, packet, linkRows, untouched } = page;

  return (
    <FiguresProvider rfpId={rfp_id} figures={figuresOf(db, rfp_id)}>
    {/* DESIGN.md "Workbench": reviewers on the left, the open packet on the right; stacked when narrow. No packets yet: no list. */}
    {(() => {
      const detail = (
        <div className="min-h-0 flex-1 overflow-y-auto px-(--gutter) pt-5 pb-8 @max-3xl/bench:flex-none @max-3xl/bench:overflow-visible">
          <div className="flex max-w-3xl flex-col gap-6">
            {reviewers.length === 0 && ask && <ListToolbar acts={ask} />}
            {reviewers.length === 0 && (
              <Card id="packets-h" title="Reviewer packets" bodyClassName="p-4">
                <EmptyState icon={Users} title="No answer has asked for a reviewer yet." body="Answers name the domain reviews they need as they are drafted." />
              </Card>
            )}
            {packet && (
              <section aria-labelledby="packet-h" className="flex flex-col gap-4">
                <WorkbenchHead
                  id="packet-h"
                  title={
                    <>
                      {packet.name}
                      {packet.department ? <span className="font-normal text-muted-foreground">, {packet.department}</span> : null}
                    </>
                  }
                  meta={`${packet.items.length} ${packet.items.length === 1 ? "answer" : "answers"} in ${[...new Set(packet.items.flatMap((e) => e.matched_domains))].map((d) => label(d)).join(", ")}. ${packetDue(packet.due_at, rfpAsksLive(db, rfp_id, new Date()))}.`}
                />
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
                    <p className="text-pretty whitespace-pre-line">{rowsAsWords(entry.requirement.requirement_text)}</p>
                    <h3 className={H3}>What they are asked to confirm</h3>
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
      );
      if (reviewers.length === 0) return <div data-page-bleed className="@container/bench flex h-full min-h-0 flex-col">{detail}</div>;
      return (
        <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
        <Workbench
          narrow="stack"
          listLabel="Reviewers"
          detailLabel={packet?.name}
          list={
            <>
            {ask && <ListToolbar className="shrink-0 px-(--gutter) py-2 [--bar-gutter:var(--gutter)]" acts={ask} />}
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {reviewers.map((r) => (
                <li key={r.person_id}>
                  <QueueRow
                    href={`/rfps/${rfp_id}/review?view=packets&person=${r.person_id}`}
                    selected={r.person_id === personId}
                    title={r.name}
                    meta={r.department ?? "No department saved"}
                    trailing={<span className="tabular-nums">{r.item_count} {r.item_count === 1 ? "answer" : "answers"}</span>}
                  />
                </li>
              ))}
            </ul>
            </>
          }
        >
          {detail}
        </Workbench>
        </div>
      );
    })()}
    </FiguresProvider>
  );
}
