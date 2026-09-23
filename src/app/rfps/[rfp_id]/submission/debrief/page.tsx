import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Quiet, Section } from "@/components/decide/section";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { DebriefForm, MarkAnswerForm } from "@/components/submission/debrief-forms";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { lastEvent } from "@/lib/export/paths";
import { latestOutcome } from "@/lib/export/submission";
import { debriefAnswers, latestDebrief } from "@/lib/outcomes/outcomes";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { actorName } from "@/lib/shell/people";
import { submitAnswerMark, submitDebrief } from "./actions";

export const metadata = { title: "Debrief · TSI RFX" };
export const dynamic = "force-dynamic";

function Facts({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-xs text-muted-foreground">{k}</dt>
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
export default async function DebriefPage({ params }: PageProps<"/rfps/[rfp_id]/submission/debrief">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const who = (id: string | null | undefined) => actorName(id, roster);
  const me = who(DEMO_ACTOR_ID);

  const outcome = latestOutcome(db, rfp_id);
  const debrief = latestDebrief(db, rfp_id);
  const answers = debriefAnswers(db, rfp_id);
  const marked = answers.filter((a) => a.mark).length;
  const ev = (type: Parameters<typeof lastEvent>[2]) => {
    const e = lastEvent(db, rfp_id, type);
    return e ? `event:${e.sequence}` : undefined;
  };

  return (
    <div className="@container flex max-w-[68ch] flex-col gap-3">
      <header className="flex flex-col gap-1">
        <h2 className="text-[15px] font-semibold">Debrief</h2>
        <p className="text-[13px] text-pretty text-muted-foreground">
          What this bid teaches the next one. Notes go to the next decision package with this issuer or line of business. Answer marks move their library sources up or down in search.
        </p>
      </header>

      <div className="flex flex-col">
        <Section
          n={1}
          id="d-outcome"
          title="Outcome"
          ev={ev("outcome.recorded")}
          aside={outcome?.final_outcome ? <GovernanceChip family={outcome.final_outcome === "won" ? "supports" : outcome.final_outcome === "lost" ? "contradicts" : "neutral"} label={label(outcome.final_outcome)} /> : null}
        >
          {outcome ? (
            <Facts
              rows={[
                ["Final outcome", label(outcome.final_outcome)],
                ["Confirmed by", outcome.confirmed_by ? `${who(outcome.confirmed_by)}${outcome.confirmed_at ? `, ${formatDateTime(outcome.confirmed_at)}` : ""}` : "Nobody yet"],
                ...(outcome.outcome_reason ? ([["Why", outcome.outcome_reason]] as Array<[string, string]>) : []),
                ...(outcome.client_feedback ? ([["Client feedback", outcome.client_feedback]] as Array<[string, string]>) : []),
              ]}
            />
          ) : (
            <Quiet>
              No outcome yet. Record it on{" "}
              <Link href={`/rfps/${rfp_id}/submission#s-outcome`} className="text-link underline-offset-2 hover:underline">
                Checklist
              </Link>{" "}
              at award, then debrief here.
            </Quiet>
          )}
        </Section>

        <Section n={2} id="d-notes" title="What worked and what to change" ev={ev("outcome.debrief_recorded")}>
          {debrief && (
            <Facts
              rows={[
                ...(debrief.what_worked ? ([["What worked", debrief.what_worked]] as Array<[string, string]>) : []),
                ...(debrief.what_to_change ? ([["What to change", debrief.what_to_change]] as Array<[string, string]>) : []),
                ...(debrief.awarded_to ? ([["Awarded to", debrief.awarded_to]] as Array<[string, string]>) : []),
                ["Recorded by", `${who(debrief.recorded_by)}, ${formatDateTime(debrief.recorded_at)}`],
              ]}
            />
          )}
          {outcome ? (
            <details open={!debrief} className="group/later">
              <summary className="cursor-pointer text-[13px] text-link underline decoration-link/40 underline-offset-2 select-none group-open/later:mb-3 hover:decoration-link">
                {debrief ? "Record a new debrief" : "Record the debrief"}
              </summary>
              <DebriefForm rfpId={rfp_id} actorName={me} won={outcome.final_outcome === "won"} submit={submitDebrief} />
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
          aside={answers.length ? <span className="text-xs text-muted-foreground tabular-nums">{marked} of {answers.length} marked</span> : null}
        >
          {answers.length === 0 ? (
            <Quiet>No approved answers on this RFP, so there is nothing to mark.</Quiet>
          ) : (
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface">
              {answers.map((a) => (
                <li key={a.requirement_id} className="flex flex-col gap-2 px-3 py-2.5">
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-xs text-muted-foreground">{a.label}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={a.question}>
                      {a.question}
                    </span>
                    {a.mark ? (
                      <GovernanceChip family={a.mark.mark === "reuse" ? "supports" : "unverified"} label={a.mark.mark === "reuse" ? "Reuse" : "Rework"} />
                    ) : (
                      <span className="text-xs text-muted-foreground">Not marked</span>
                    )}
                  </div>
                  <p className="text-[13px] text-pretty text-muted-foreground">{a.excerpt}</p>
                  {a.mark?.note && (
                    <p className="text-xs text-pretty">
                      <span className="text-muted-foreground">{who(a.mark.marked_by)}: </span>
                      {a.mark.note}
                    </p>
                  )}
                  <details className="group/later">
                    <summary className="cursor-pointer text-xs text-link underline decoration-link/40 underline-offset-2 select-none group-open/later:mb-2 hover:decoration-link">
                      {a.mark ? "Change the mark" : "Mark this answer"}
                    </summary>
                    <MarkAnswerForm rfpId={rfp_id} requirementId={a.requirement_id} current={a.mark?.mark ?? null} actorName={me} submit={submitAnswerMark} />
                  </details>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    Version {a.version} · {a.source_count} library {a.source_count === 1 ? "source" : "sources"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}
