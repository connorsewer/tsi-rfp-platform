import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { DebriefForm, MarkAnswerForm } from "@/components/submission/debrief-forms";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { lastEvent } from "@/lib/export/paths";
import { latestAuthorization } from "@/lib/export/submission";
import { OutcomeForm, ResolveMismatchForm } from "@/components/submission/forms";
import * as E from "@/lib/domain/enums";
import { submitMismatchResolution, submitOutcome } from "../actions";
import { debriefPage } from "@/lib/outcomes/debrief-page";
import { awardLine } from "@/lib/outcomes/outcomes";
import { hasAward, type AwardRead } from "@/lib/outcomes/notes-reader";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { editDebriefAction, readNotesAction, submitAnswerMark, submitDebrief } from "./actions";
import { ReadNotes } from "@/components/submission/read-notes";
import { noticeText } from "@/lib/intake/addenda";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { StatePill, Tag } from "@/components/tsi/state-pill";
import { EmptyState } from "@/components/tsi/empty-state";
import { ThumbsUp, Trophy } from "lucide-react";
import { WhoCan } from "@/components/shell/who-can";
import { RecordFrame } from "@/components/rfp/record-frame";
import { pastDeadline } from "@/lib/rfp/past-deadline";
import { isClosed } from "@/lib/rfp/lifecycle";

export const metadata = { title: "Debrief · Signet" };
export const dynamic = "force-dynamic";

/** A disclosure that opens a form in place: reads as a quiet link, focuses like one. */
const OPENER = cn(LINK_ALONE, "w-fit cursor-pointer list-none text-table select-none [&::-webkit-details-marker]:hidden");

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-table">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="pt-px text-meta text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-pretty whitespace-pre-line">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Nikki's post-mortem stage. Submit › Debrief: once an outcome is on record, what worked,
 * what to change, and a reuse or rework mark per approved answer. The debrief feeds the
 * next decision package; the marks feed library ranking.
 */
export default async function DebriefPage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/submission/debrief">) {
  await showViewerTimes();
  const signed = await signedIn();
  const { rfp_id } = await params;
  const { notice } = await searchParams;
  const db = getDb();
  const canEdit = signed.role !== "viewer";
  const page = debriefPage(db, rfp_id, canEdit);
  if (!page) notFound();
  const { rfp, roster, outcome, resolution, all, awardReads, debrief, answers, marked, receipt, notes, leftToFill, outcomeOnly } = page;
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);
  const p = notes?.proposal;
  const readKey = p?.read_at ?? "none";
  // D-126: "Read it in Debrief" from an intake notice opens the paste box with the notice in it.
  const noticeWords = canEdit && typeof notice === "string" ? noticeText(db, notice, rfp_id) : null;
  // D-194 3c: the read an award came from, named and opened in the evidence panel.
  const fromRead = (r: AwardRead | null | undefined) => r && { label: `Pasted ${r.kind}, ${formatDateTime(r.at)}`, href: `?ev=${encodeURIComponent(`event:${r.sequence}`)}`, kind: r.kind };
  const ev = (type: Parameters<typeof lastEvent>[2]) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };

  // Debrief is the one page where a closed RFP's record is still changed, so it
  // lifts the layout's record frame: its forms and "Only … can" lines stay.
  return (
    <RecordFrame closed={false}>
    <div className="@container grid w-full items-start @4xl:grid-cols-[minmax(0,1fr)_20rem] @4xl:gap-card-gap">
    {/* Same columns as Submit's Checklist (its main column and the 20rem rail's room), so the cards keep one width across the stage. */}
    <div className="flex min-w-0 flex-col gap-card-gap">
      {/* No intro paragraph and no heading: the tab says Debrief (rule 15). The marked count sits on the answers section. */}
      {canEdit && receipt && leftToFill && (
        <ReadNotes
          key={noticeWords ? `notice:${notice}` : "paste"}
          rfpId={rfp_id}
          read={readNotesAction}
          initial={noticeWords ?? ""}
          hint={noticeWords ? "The notice from Intake is below. Fill in from it, then check each form and record it." : !outcome ? "Do you have the award or regret notice? Paste it here, and Signet fills in the outcome." : "Paste your notes from the debrief call or the score sheet, and Signet fills in the debrief and each answer's result."}
        />
      )}

      <div className="flex flex-col gap-card-gap">
        <Section
          n={outcomeOnly ? undefined : 1}
          id="d-outcome"
          // Rule 14: the card keeps its band. Alone it is unnumbered; with the notes and answers it is Section 1.
          title="Outcome"
          label="Outcome"
          ev={ev("outcome.recorded")}
          aside={outcome?.final_outcome ? <StatePill done>{label(outcome.final_outcome)}</StatePill> : null}
        >
          {outcome ? (
            <>
              <Facts
                rows={[
                  // The outcome itself is the chip beside the heading; the facts are who and why.
                  ["Confirmed by", outcome.confirmed_by ? `${who(outcome.confirmed_by)}${outcome.confirmed_at ? `, ${formatDateTime(outcome.confirmed_at)}` : ""}` : "Nobody yet"],
                  ...(outcome.outcome_reason ? ([["Why", outcome.outcome_reason]] as Array<[string, string]>) : []),
                  ...(outcome.client_feedback ? ([["Client feedback", outcome.client_feedback]] as Array<[string, string]>) : []),
                  [
                    "In the CRM",
                    outcome.reconciliation_status === "aligned"
                      ? `${outcome.deal_status ?? "Recorded"}. The CRM and this record agree.`
                      : outcome.reconciliation_status === "mismatch"
                        ? `${outcome.deal_status ?? "Not yet recorded"}. The CRM and this record disagree.`
                        : "Waiting for the CRM’s final status",
                  ],
                ]}
              />
              {resolution && <Quiet>Mismatch resolved by {who(resolution.actor_id)}. Both sources stay on the record.</Quiet>}
              {canEdit && outcome.reconciliation_status === "mismatch" && !resolution && (
                <ResolveMismatchForm rfpId={rfp_id} actorName={me} dealStatus={outcome.deal_status} disposition={outcome.rfp_disposition ?? label(outcome.final_outcome)} outcomes={E.FINAL_OUTCOME} submit={submitMismatchResolution} />
              )}
              {canEdit && (
                <details>
                  <summary className={OPENER}>Record outcome again</summary>
                  <div className="pt-3">
                    <OutcomeForm rfpId={rfp_id} actorName={me} outcomes={E.FINAL_OUTCOME} submit={submitOutcome} />
                  </div>
                </details>
              )}
            </>
          ) : (
            // The outcome is recorded here, where the post-mortem starts, once a receipt exists.
            receipt && !canEdit ? (
              <WhoCan action="app/rfps/[rfp_id]/submission/actions.ts submitOutcome" act="record outcomes" />
            ) : receipt ? (
              <OutcomeForm
                key={readKey}
                rfpId={rfp_id}
                actorName={me}
                outcomes={E.FINAL_OUTCOME}
                submit={submitOutcome}
                suggested={
                  notes?.outcome && p?.final_outcome
                    ? {
                        final_outcome: p.final_outcome,
                        reason: [p.awarded_to && !p.outcome_reason.includes(p.awarded_to) ? `Awarded to ${p.awarded_to}.` : "", p.outcome_reason].filter(Boolean).join(" "),
                        themes: p.loss_themes,
                        feedback: p.client_feedback,
                      }
                    : undefined
                }
              />
            ) : (
              // DESIGN.md Empty states: one sentence and the act that unblocks it.
              <EmptyState
                icon={Trophy}
                className="py-0"
                title="No outcome yet. It is recorded here once the receipt is in."
                action={
                  // S-18: one next step, the header's. Past the deadline it is "Did this go out?" on Submit; before it, a receipt
                  // needs an authorization first, so the link names the step that is open now.
                  !isClosed(rfp.lifecycle_state) && pastDeadline(rfp, new Date()) ? (
                    <TextLink href={`/rfps/${rfp_id}/submission#s-sent`}>Did this go out? Answer it on Submit</TextLink>
                  ) : latestAuthorization(db, rfp_id) ? (
                    <TextLink href={`/rfps/${rfp_id}/submission#s-receipt`}>Record the receipt on Submit</TextLink>
                  ) : (
                    <TextLink href={`/rfps/${rfp_id}/submission#s-authorize`}>Authorize the submission on Submit</TextLink>
                  )
                }
              />
            )
          )}
        </Section>

        {/* Before an outcome the rest of the debrief has nothing to hold, so it waits in one line. */}
        {outcomeOnly ? (
          null
        ) : (
        <>
        <Section n={2} id="d-notes" title="What worked and what to change" ev={ev("outcome.debrief_recorded")}>
          {/* Every debrief shows, newest first, and each one can be corrected in place. */}
          {all.map((d, i) => (
            <div key={d.debrief_id} className={cn("flex flex-col gap-2", i > 0 && "border-t border-border pt-3")}>
              {i === 1 && <h3 className="text-meta font-semibold text-muted-foreground">Earlier {all.length === 2 ? "debrief" : "debriefs"}</h3>}
              <Facts
                rows={[
                  ...(d.what_worked ? ([["What worked", d.what_worked]] as Array<[string, string]>) : []),
                  ...(d.what_to_change ? ([["What to change", d.what_to_change]] as Array<[string, string]>) : []),
                  ...(d.awarded_to ? ([["Awarded to", d.awarded_to]] as Array<[string, string]>) : []),
                  ...(awardLine(d)
                    ? ([
                        [
                          "Award",
                          <>
                            <span className="tabular-nums">{awardLine(d)}</span>
                            {awardReads.get(d.debrief_id) && (
                              <span className="text-meta text-muted-foreground">
                                {" · From "}
                                <TextLink inline href={fromRead(awardReads.get(d.debrief_id))!.href} scroll={false}>
                                  {fromRead(awardReads.get(d.debrief_id))!.label}
                                </TextLink>
                              </span>
                            )}
                          </>,
                        ],
                      ] as Array<[string, React.ReactNode]>)
                    : []),
                  ["Recorded by", `${who(d.recorded_by)}, ${formatDateTime(d.recorded_at)}`],
                ]}
              />
              {canEdit && (
                // Keyed by its words, so a saved edit closes the form and shows the new text.
                <details key={[d.what_worked, d.what_to_change, d.awarded_to, d.award_value, d.award_price, d.award_bidders].join("|")} className="group/later">
                  <summary className={cn(OPENER, "group-open/later:mb-3")}>Edit this debrief</summary>
                  <DebriefForm
                    rfpId={rfp_id}
                    actorName={me}
                    won={outcome?.final_outcome === "won"}
                    submit={editDebriefAction}
                    initial={{ debrief_id: d.debrief_id, what_worked: d.what_worked, what_to_change: d.what_to_change, awarded_to: d.awarded_to, award_value: d.award_value, award_price: d.award_price, award_bidders: d.award_bidders }}
                    from={fromRead(awardReads.get(d.debrief_id)) ?? undefined}
                  />
                </details>
              )}
            </div>
          ))}
          {outcome && !canEdit ? (
            !debrief && <WhoCan action="app/rfps/[rfp_id]/submission/debrief/actions.ts submitDebrief" act="record the debrief" />
          ) : outcome ? (
            <details key={readKey} open={!debrief || !!notes?.debrief} className="group/later">
              <summary className={cn(OPENER, "group-open/later:mb-3")}>
                {debrief ? "Record a new debrief" : "Record the debrief"}
              </summary>
              <DebriefForm
                rfpId={rfp_id}
                actorName={me}
                won={outcome.final_outcome === "won"}
                submit={submitDebrief}
                suggested={
                  notes?.debrief && p
                    ? { what_worked: p.what_worked || null, what_to_change: p.what_to_change || null, awarded_to: p.awarded_to, award_value: p.award_value ?? null, award_price: p.award_price ?? null, award_bidders: p.award_bidders ?? null }
                    : undefined
                }
                from={notes?.debrief && p && hasAward(p) ? (fromRead(notes.read) ?? undefined) : undefined}
              />
            </details>
          ) : (
            <Quiet>Opens once the outcome is on record.</Quiet>
          )}
        </Section>

        <Section
          n={3}
          id="d-answers"
          title="Answers to reuse or rework"
          ev={ev("response_item.outcome_marked")}
          aside={answers.length ? <span className="text-meta text-muted-foreground">{marked} of {answers.length} marked. A mark moves the answer&rsquo;s library sources up or down in search.{canEdit ? "" : " Only writers mark answers."}</span> : null}
        >
          {answers.length === 0 ? (
            <EmptyState icon={ThumbsUp} className="py-0" title="No approved answers on this RFP, so there is nothing to mark." />
          ) : (
            <ul className="flex flex-col divide-y divide-border border-y border-border">
              {answers.map((a) => (
                <li key={a.requirement_id} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 py-3">
                  <span className="pt-px text-meta text-muted-foreground tabular-nums">{a.label}</span>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-baseline gap-3">
                      <span className="min-w-0 flex-1 truncate text-table font-semibold" title={a.question}>
                        {a.question}
                      </span>
                      {/* Exceptions only: a mark shows, an unmarked answer says nothing and the heading counts them. A mark is a person's note, not a verdict, so it is a neutral tag (DESIGN.md Color). */}
                      {a.mark && <Tag>{a.mark.mark === "reuse" ? "Reuse" : "Rework"}</Tag>}
                    </div>
                    <p className="text-table text-pretty text-muted-foreground">{a.excerpt}</p>
                    {a.mark?.note && (
                      <p className="text-meta text-pretty">
                        <span className="text-muted-foreground">{who(a.mark.marked_by)}: </span>
                        {a.mark.note}
                      </p>
                    )}
                    <span className="text-meta text-tertiary tabular-nums">
                      Version {a.version} · {a.source_count} library {a.source_count === 1 ? "source" : "sources"}
                    </span>
                    {canEdit && (
                      <details key={readKey} open={!!notes?.marks.get(a.requirement_id)} className="group/later">
                        <summary className={cn(OPENER, "group-open/later:mb-3")}>{notes?.marks.get(a.requirement_id) ? "Mark suggested from the notes" : a.mark ? "Change the mark" : "Mark this answer"}</summary>
                        <MarkAnswerForm rfpId={rfp_id} requirementId={a.requirement_id} actorName={me} submit={submitAnswerMark} suggested={notes?.marks.get(a.requirement_id)} />
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
        </>
        )}
      </div>
    </div>
    </div>
    </RecordFrame>
  );
}
