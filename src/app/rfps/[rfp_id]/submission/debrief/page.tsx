import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { DebriefForm, MarkAnswerForm } from "@/components/submission/debrief-forms";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { lastEvent } from "@/lib/export/paths";
import { latestOutcome, latestReceipt, mismatchResolution } from "@/lib/export/submission";
import { OutcomeForm, ResolveMismatchForm } from "@/components/submission/forms";
import * as E from "@/lib/domain/enums";
import { submitMismatchResolution, submitOutcome } from "../actions";
import { debriefAnswers, listDebriefs } from "@/lib/outcomes/outcomes";
import { me as signedIn } from "@/lib/shell/me";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";
import { editDebriefAction, readNotesAction, submitAnswerMark, submitDebrief } from "./actions";
import { ReadNotes } from "@/components/submission/read-notes";
import { pendingNotes } from "@/lib/outcomes/notes-reader";
import { noticeText } from "@/lib/intake/addenda";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Debrief · TSI RFX" };
export const dynamic = "force-dynamic";

/** A disclosure that opens a form in place: reads as a quiet link, focuses like one. */
const OPENER = "w-fit cursor-pointer list-none rounded-xs text-table text-link underline-offset-2 outline-none select-none hover:underline focus-visible:focus-ring [&::-webkit-details-marker]:hidden";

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
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(signed.actorId);

  const outcome = latestOutcome(db, rfp_id);
  // Audit A5-13: the outcome is recorded only here, so the CRM's disposition and the mismatch fix sit here too.
  const resolution = outcome?.reconciliation_status === "mismatch" ? mismatchResolution(db, outcome.outcome_record_id) : undefined;
  const all = listDebriefs(db, rfp_id);
  const debrief = all[0];
  const canEdit = signed.role !== "viewer";
  const answers = debriefAnswers(db, rfp_id);
  const marked = answers.filter((a) => a.mark).length;
  const receipt = latestReceipt(db, rfp_id);
  // D-118: what the last pasted notice or notes proposed, for the forms nobody has recorded since.
  const notes = canEdit ? pendingNotes(db, rfp_id) : null;
  const p = notes?.proposal;
  const readKey = p?.read_at ?? "none";
  // D-126: "Read it in Debrief" from an intake notice opens the paste box with the notice in it.
  const noticeWords = canEdit && typeof notice === "string" ? noticeText(db, notice, rfp_id) : null;
  const leftToFill = !outcome || !debrief || answers.some((a) => !a.mark);
  const ev = (type: Parameters<typeof lastEvent>[2]) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };

  // Audit RF-40: before an outcome the rest of the debrief has nothing to hold.
  const outcomeOnly = !outcome && !debrief && marked === 0;
  return (
    <div className="@container flex w-full max-w-split flex-col gap-4">
      {/* No intro paragraph: where each part goes is said beside it (the form's help, the answers' aside). */}
      <SectionHeading title="Debrief" meta={answers.length && (outcome || marked > 0) ? `${marked} of ${answers.length} ${answers.length === 1 ? "answer" : "answers"} marked` : undefined} />

      {canEdit && receipt && leftToFill && (
        <ReadNotes
          key={noticeWords ? `notice:${notice}` : "paste"}
          rfpId={rfp_id}
          read={readNotesAction}
          initial={noticeWords ?? ""}
          hint={noticeWords ? "The notice from Intake is below. Fill in from it, then check each form and record it." : !outcome ? "Got the award or regret notice? Paste it here and the outcome fills in." : "Paste your notes from the debrief call or the score sheet, and the debrief and the answers' marks fill in."}
        />
      )}

      <div className="flex flex-col">
        <Section
          n={outcomeOnly ? undefined : 1}
          id="d-outcome"
          title="Outcome"
          ev={ev("outcome.recorded")}
          aside={outcome?.final_outcome ? <GovernanceChip family={outcome.final_outcome === "won" ? "supports" : outcome.final_outcome === "lost" ? "contradicts" : "neutral"} label={label(outcome.final_outcome)} /> : null}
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
                        ? `${outcome.deal_status ?? "Not recorded"}. The CRM and this record disagree.`
                        : "Waiting on the CRM’s disposition",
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
            // Flow review Phase 2: the outcome is recorded here, where the post-mortem starts, once a receipt exists.
            receipt ? (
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
              <Quiet>
                No outcome yet. It can be recorded here once the receipt is on the{" "}
                <TextLink href={`/rfps/${rfp_id}/submission#s-receipt`}>Checklist</TextLink>. The debrief notes and the reuse or rework marks follow it.
              </Quiet>
            )
          )}
        </Section>

        {/* Audit RF-40: before an outcome the rest of the debrief has nothing to hold, so it waits in one line. */}
        {outcomeOnly ? (
          null
        ) : (
        <>
        <Section n={2} id="d-notes" title="What worked and what to change" ev={ev("outcome.debrief_recorded")}>
          {/* Audit AE-2: every debrief shows, newest first, and each one can be corrected in place. */}
          {all.map((d, i) => (
            <div key={d.debrief_id} className={cn("flex flex-col gap-2", i > 0 && "border-t border-border pt-3")}>
              {i === 1 && <h3 className="text-meta font-semibold text-muted-foreground">Earlier {all.length === 2 ? "debrief" : "debriefs"}</h3>}
              <Facts
                rows={[
                  ...(d.what_worked ? ([["What worked", d.what_worked]] as Array<[string, string]>) : []),
                  ...(d.what_to_change ? ([["What to change", d.what_to_change]] as Array<[string, string]>) : []),
                  ...(d.awarded_to ? ([["Awarded to", d.awarded_to]] as Array<[string, string]>) : []),
                  ["Recorded by", `${who(d.recorded_by)}, ${formatDateTime(d.recorded_at)}`],
                ]}
              />
              {canEdit && (
                // Keyed by its words, so a saved edit closes the form and shows the new text.
                <details key={[d.what_worked, d.what_to_change, d.awarded_to].join("|")} className="group/later">
                  <summary className={cn(OPENER, "group-open/later:mb-3")}>Edit this debrief</summary>
                  <DebriefForm
                    rfpId={rfp_id}
                    actorName={me}
                    won={outcome?.final_outcome === "won"}
                    submit={editDebriefAction}
                    initial={{ debrief_id: d.debrief_id, what_worked: d.what_worked, what_to_change: d.what_to_change, awarded_to: d.awarded_to }}
                  />
                </details>
              )}
            </div>
          ))}
          {outcome ? (
            <details key={readKey} open={!debrief || !!notes?.debrief} className="group/later">
              <summary className={cn(OPENER, "group-open/later:mb-3")}>
                {debrief ? "Record a new debrief" : "Record the debrief"}
              </summary>
              <DebriefForm
                rfpId={rfp_id}
                actorName={me}
                won={outcome.final_outcome === "won"}
                submit={submitDebrief}
                suggested={notes?.debrief && p ? { what_worked: p.what_worked || null, what_to_change: p.what_to_change || null, awarded_to: p.awarded_to } : undefined}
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
          aside={answers.length ? <span className="text-meta text-muted-foreground">A mark moves the answer&rsquo;s library sources up or down in search.</span> : null}
        >
          {answers.length === 0 ? (
            <Quiet>No approved answers on this RFP, so there is nothing to mark.</Quiet>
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
                      {/* Exceptions only: a mark is a verdict and shows; an unmarked answer says nothing, the heading counts them. */}
                      {a.mark && <GovernanceChip family={a.mark.mark === "reuse" ? "supports" : "unverified"} label={a.mark.mark === "reuse" ? "Reuse" : "Rework"} />}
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
                    <details key={readKey} open={!!notes?.marks.get(a.requirement_id)} className="group/later">
                      <summary className={cn(OPENER, "group-open/later:mb-3")}>{notes?.marks.get(a.requirement_id) ? "Mark suggested from the notes" : a.mark ? "Change the mark" : "Mark this answer"}</summary>
                      <MarkAnswerForm rfpId={rfp_id} requirementId={a.requirement_id} actorName={me} submit={submitAnswerMark} suggested={notes?.marks.get(a.requirement_id)} />
                    </details>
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
  );
}
