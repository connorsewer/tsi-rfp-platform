import { desc } from "drizzle-orm";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";

export const metadata = { title: "Intake · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function IntakePage() {
  const db = getDb();
  const rows = await db.select().from(intake_events).orderBy(desc(intake_events.received_datetime)).limit(50).all();

  return (
    <>
      <PageHeader title="Intake" lede="What arrived, how it was classified, and what the system suggests next. A person confirms every routing." />
      <Panel className="overflow-x-auto" scrollLabel="Intake events table">
        {rows.length === 0 ? (
          <EmptyState
            title="No intake events"
            body="Nothing has arrived through the mailbox yet. Until the intake module lands, add an RFP by hand from the command center and upload its package there."
          />
        ) : (
          <table className="w-full min-w-[900px] border-collapse">
            <caption className="sr-only">Recent intake events</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Received</th>
                <th scope="col" className={TH}>Subject</th>
                <th scope="col" className={TH}>Channel</th>
                <th scope="col" className={TH}>Classification</th>
                <th scope="col" className={TH}>Confidence</th>
                <th scope="col" className={TH}>Suggested action</th>
                <th scope="col" className={TH}>Confirm</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.intake_event_id} className="border-b border-border last:border-0">
                  <td className={`${TD} whitespace-nowrap tabular-nums text-muted-foreground`}>{formatDateTime(row.received_datetime)}</td>
                  <td className={`${TD} max-w-sm font-semibold`}>
                    <span className="line-clamp-2">{row.subject_line ?? "No subject"}</span>
                  </td>
                  <td className={`${TD} text-muted-foreground`}>{label(row.source_channel)}</td>
                  <td className={TD}>
                    <span className="inline-flex items-center rounded-sm border border-border bg-card px-2 py-0.5 text-xs font-semibold">
                      {label(row.classification)}
                    </span>
                  </td>
                  <td className={TD}><ConfidenceBand value={row.recommendation_confidence} /></td>
                  <td className={TD}>{label(row.recommended_action)}</td>
                  <td className={TD}>
                    <Button size="sm" variant="outline" disabled aria-describedby="confirm-disabled-note">
                      Confirm
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <p id="confirm-disabled-note" className="mt-3 text-pretty text-sm text-muted-foreground">
        Confirm is off until the intake module lands. Routing stays a human decision.
      </p>
    </>
  );
}
