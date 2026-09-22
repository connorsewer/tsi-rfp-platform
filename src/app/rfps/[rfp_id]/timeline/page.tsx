import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { EmptyState, Panel } from "@/components/rfp/page-header";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { ACTOR_TYPE } from "@/lib/domain/enums";
import { workflow_events } from "@/lib/domain/schema";

export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function TimelinePage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/timeline">) {
  const { rfp_id } = await params;
  const { actor_type } = await searchParams;
  const selected = ACTOR_TYPE.find((t) => t === actor_type) ?? null;

  const db = getDb();
  const events = await db
    .select()
    .from(workflow_events)
    .where(eq(workflow_events.rfp_id, rfp_id))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const rows = selected ? events.filter((e) => e.actor_type === selected) : events;

  const base = `/rfps/${rfp_id}/timeline`;
  const chips = [{ key: null, label: "All actors" }, ...ACTOR_TYPE.map((t) => ({ key: t, label: label(t) }))];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase text-muted-foreground">Actor</span>
        {chips.map((chip) => {
          const on = chip.key === selected;
          return (
            <Link
              key={chip.label}
              href={chip.key ? `${base}?actor_type=${chip.key}` : base}
              aria-current={on ? "true" : undefined}
              className={`rounded-sm border px-2.5 py-1 text-xs font-semibold outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${
                on ? "border-accent bg-accent/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {chip.label}
            </Link>
          );
        })}
      </div>

      <Panel className="overflow-x-auto" scrollLabel="Workflow events table">
        {events.length === 0 ? (
          <EmptyState
            title="No events yet"
            body="The timeline fills as work happens. Load a package or record a decision and the events appear here in order."
          />
        ) : rows.length === 0 ? (
          <EmptyState title="Nothing from this actor" body="No event on this RFP has that actor type. Switch to All actors." />
        ) : (
          <table className="w-full min-w-[900px] border-collapse">
            <caption className="sr-only">Workflow events for this RFP, in sequence order</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Time</th>
                <th scope="col" className={TH}>Actor</th>
                <th scope="col" className={TH}>Event</th>
                <th scope="col" className={TH}>State change</th>
                <th scope="col" className={TH}>Reason</th>
                <th scope="col" className={TH}>Related object</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.sequence} className="border-b border-border last:border-0">
                  <td className={`${TD} whitespace-nowrap tabular-nums text-muted-foreground`}>{formatDateTime(e.event_at)}</td>
                  <td className={TD}>
                    {e.actor_id}
                    <span className="mt-0.5 block text-xs text-muted-foreground">{label(e.actor_type)}</span>
                  </td>
                  <td className={`${TD} font-semibold`}>{e.event_type}</td>
                  <td className={TD}>
                    {e.previous_state || e.new_state ? (
                      <span className="text-sm">
                        {label(e.previous_state) } <span aria-hidden>→</span>
                        <span className="sr-only">to</span> {label(e.new_state)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className={`${TD} max-w-xs text-pretty text-sm text-muted-foreground`}>{e.reason ?? "—"}</td>
                  <td className={`${TD} text-sm text-muted-foreground`}>
                    {e.related_object_type ? `${e.related_object_type}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
