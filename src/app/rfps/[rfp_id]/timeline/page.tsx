import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { EmptyState, Panel } from "@/components/rfp/page-header";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { ACTOR_TYPE } from "@/lib/domain/enums";
import { ai_runs, workflow_events } from "@/lib/domain/schema";
import { TimelineExport, type ExportRow } from "./export-button";

export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-2.5 align-top text-[13px]";

/** Where a related object is actually shown, so an audit row is one click from its evidence. */
const TAB_FOR_OBJECT: Record<string, string> = {
  package_item: "package",
  document_chunk: "package",
  portal_checklist: "package",
  extracted_field: "extraction",
  requirement: "requirements",
  requirement_gate: "requirements",
  decision_package: "decision",
  bid_decision: "decision",
  support_tier_assignment: "decision",
  predecision_authorization: "decision",
  project_milestone: "plan",
  milestone: "plan",
  task: "plan",
  retrieval_snapshot: "drafting",
  response_item: "drafting",
  sme_question: "review",
  submission_authorization: "submission",
  submission_receipt: "submission",
  rfp_opportunity: "package",
};

function chipClass(on: boolean) {
  return `rounded-sm border px-2.5 py-1 text-xs font-semibold outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${
    on ? "border-accent bg-accent/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
  }`;
}

export default async function TimelinePage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/timeline"> ) {
  const { rfp_id } = await params;
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

  const actorType = ACTOR_TYPE.find((t) => t === one(query.actor_type)) ?? null;
  const family = one(query.family) ?? null;
  const correlationId = one(query.correlation_id) ?? null;
  const showAiRuns = one(query.ai) === "1";

  const db = getDb();
  const events = db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).orderBy(asc(workflow_events.sequence)).all();
  const runs = new Map(db.select().from(ai_runs).where(eq(ai_runs.rfp_id, rfp_id)).all().map((r) => [r.ai_run_id, r] as const));

  const families = [...new Set(events.map((e) => e.event_type.split(".")[0]))].sort();
  const rows = events.filter(
    (e) =>
      (!actorType || e.actor_type === actorType) &&
      (!family || e.event_type.startsWith(`${family}.`)) &&
      (!correlationId || e.correlation_id === correlationId),
  );

  const base = `/rfps/${rfp_id}/timeline`;
  const href = (over: Record<string, string | null>) => {
    const next = new URLSearchParams();
    const merged = { actor_type: actorType, family, correlation_id: correlationId, ai: showAiRuns ? "1" : null, ...over };
    for (const [key, value] of Object.entries(merged)) if (value) next.set(key, value);
    const qs = next.toString();
    return qs ? `${base}?${qs}` : base;
  };

  const exportRows: ExportRow[] = rows.map((e) => {
    const run = e.related_object_type === "ai_run" && e.related_object_id ? runs.get(e.related_object_id) : undefined;
    return {
      sequence: e.sequence,
      event_at: e.event_at,
      event_type: e.event_type,
      actor_type: e.actor_type,
      actor_id: e.actor_id,
      previous_state: e.previous_state,
      new_state: e.new_state,
      reason: e.reason,
      correlation_id: e.correlation_id,
      related_object_type: e.related_object_type,
      related_object_id: e.related_object_id,
      provider: run?.provider ?? null,
      model_id: run?.model_id ?? null,
      tokens: run ? run.input_tokens + run.output_tokens : null,
      cost_usd: run?.cost_usd ?? null,
    };
  });

  const filtersOn = Boolean(actorType || family || correlationId);

  return (
    <>
      <div className="mb-4 grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase text-muted-foreground">Actor</span>
          <Link href={href({ actor_type: null })} aria-current={actorType === null ? "true" : undefined} className={chipClass(actorType === null)}>
            All actors
          </Link>
          {ACTOR_TYPE.map((t) => (
            <Link key={t} href={href({ actor_type: t })} aria-current={actorType === t ? "true" : undefined} className={chipClass(actorType === t)}>
              {label(t)}
            </Link>
          ))}
        </div>

        {families.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase text-muted-foreground">Event family</span>
            <Link href={href({ family: null })} aria-current={family === null ? "true" : undefined} className={chipClass(family === null)}>
              All events
            </Link>
            {families.map((f) => (
              <Link key={f} href={href({ family: f })} aria-current={family === f ? "true" : undefined} className={chipClass(family === f)}>
                {f}
              </Link>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Link href={href({ ai: showAiRuns ? null : "1" })} className={chipClass(showAiRuns)}>
            {showAiRuns ? "Hide AI run detail" : "Show AI run detail"}
          </Link>
          {correlationId && (
            <span className="inline-flex items-center gap-2 rounded-sm border border-accent/40 bg-accent/10 px-2.5 py-1 text-xs">
              <span className="font-semibold">One run:</span>
              <span className="font-mono">{correlationId}</span>
              <Link href={href({ correlation_id: null })} className="font-semibold text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                Clear
              </Link>
            </span>
          )}
          <span className="ml-auto flex items-center gap-3">
            <span className="text-xs tabular-nums text-muted-foreground">
              {rows.length} of {events.length} events
            </span>
            <TimelineExport rows={exportRows} rfpId={rfp_id} withAiRuns={showAiRuns} />
          </span>
        </div>
      </div>

      <Panel className="overflow-x-auto" scrollLabel="Workflow events table">
        {events.length === 0 ? (
          <EmptyState
            title="No events yet"
            body="The timeline fills as work happens. Load a package or record a decision and the events appear here in order."
            action={
              <Link
                href={`/rfps/${rfp_id}/package`}
                className="inline-flex h-9 items-center rounded-sm border border-input bg-card px-3 text-sm font-semibold outline-offset-2 hover:border-accent hover:text-accent-strong focus-visible:outline-2 focus-visible:outline-ring"
              >
                Go to the package
              </Link>
            }
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title="Nothing matches these filters"
            body="No event on this RFP matches every filter you have set. Clear them to see the whole trail."
            action={
              <Link href={base} className="inline-flex h-9 items-center rounded-sm border border-input bg-card px-3 text-sm font-semibold outline-offset-2 hover:border-accent hover:text-accent-strong focus-visible:outline-2 focus-visible:outline-ring">
                Clear filters
              </Link>
            }
          />
        ) : (
          <table className={`w-full ${showAiRuns ? "min-w-[1180px]" : "min-w-[880px]"} border-collapse`}>
            <caption className="sr-only">Workflow events for this RFP, in sequence order</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Time</th>
                <th scope="col" className={TH}>Actor</th>
                <th scope="col" className={TH}>Event</th>
                <th scope="col" className={TH}>State change</th>
                <th scope="col" className={TH}>Reason</th>
                <th scope="col" className={TH}>Related object</th>
                <th scope="col" className={TH}>Run</th>
                {showAiRuns && (
                  <>
                    <th scope="col" className={TH}>Provider and model</th>
                    <th scope="col" className={`${TH} text-right`}>Tokens</th>
                    <th scope="col" className={`${TH} text-right`}>Cost</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const run = e.related_object_type === "ai_run" && e.related_object_id ? runs.get(e.related_object_id) : undefined;
                const tab = e.related_object_type ? TAB_FOR_OBJECT[e.related_object_type] : undefined;
                return (
                  <tr key={e.sequence} className="border-b border-border last:border-0">
                    <td className={`${TD} whitespace-nowrap tabular-nums text-muted-foreground`}>{formatDateTime(e.event_at)}</td>
                    <td className={TD}>
                      {e.actor_id}
                      <span className="mt-0.5 block text-xs text-muted-foreground">{label(e.actor_type)}</span>
                    </td>
                    <td className={`${TD} font-mono text-xs break-all`}>{e.event_type}</td>
                    <td className={TD}>
                      {e.previous_state || e.new_state ? (
                        <span className="text-sm">
                          {label(e.previous_state)} <span aria-hidden>→</span>
                          <span className="sr-only">to</span> {label(e.new_state)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className={`${TD} max-w-xs text-muted-foreground`}><span className="line-clamp-3 text-pretty" title={e.reason ?? undefined}>{e.reason ?? "—"}</span></td>
                    <td className={`${TD} text-sm`}>
                      {e.related_object_type ? (
                        tab ? (
                          <Link
                            href={`/rfps/${rfp_id}/${tab}`}
                            className="text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            {label(e.related_object_type)}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">{label(e.related_object_type)}</span>
                        )
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className={TD}>
                      <Link
                        href={href({ correlation_id: e.correlation_id })}
                        title="Show only this run"
                        className="font-mono text-xs text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {e.correlation_id.length > 14 ? `${e.correlation_id.slice(0, 14)}…` : e.correlation_id}
                        <span className="sr-only"> — show only this run</span>
                      </Link>
                    </td>
                    {showAiRuns && (
                      <>
                        <td className={`${TD} text-sm`}>
                          {run ? (
                            <>
                              {label(run.provider)}
                              <span className="mt-0.5 block font-mono text-xs text-muted-foreground">{run.model_id}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>{run ? (run.input_tokens + run.output_tokens).toLocaleString("en-US") : <span className="text-muted-foreground">—</span>}</td>
                        <td className={`${TD} text-right tabular-nums`}>
                          {run ? (run.cost_usd === null ? <span className="text-muted-foreground">Unpriced</span> : `$${run.cost_usd.toFixed(4)}`) : <span className="text-muted-foreground">—</span>}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      <p className="mt-3 max-w-3xl text-pretty text-sm text-muted-foreground">
        Events are append-only: nothing here is edited or removed.{filtersOn ? " The export covers the rows shown, with the filters applied." : " The export covers every row shown."}
      </p>
    </>
  );
}
