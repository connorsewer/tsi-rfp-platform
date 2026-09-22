import Link from "next/link";
import { desc } from "drizzle-orm";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { ConfidenceBand } from "@/components/rfp/confidence-band";
import { formatDateTime } from "@/components/rfp/dates";
import { label } from "@/components/rfp/labels";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { classificationFailures, convertedRfpName } from "@/lib/intake/intake";
import { seedIntakeQueue, DEMO_SOURCE_NAME } from "@/lib/intake/seed";
import { ClassificationChip, DuplicateFlag, ReviewNeeded } from "@/components/intake/chips";
import { NewIntakeDialog } from "@/components/intake/new-intake-dialog";

export const metadata = { title: "Intake · TSI RFX platform" };
export const dynamic = "force-dynamic";

const TH = "px-3 py-2 text-left text-xs font-semibold uppercase text-muted-foreground whitespace-nowrap";
const TD = "px-3 py-3 align-top text-[15px]";

export default async function IntakePage() {
  const db = getDb();
  // WO item 2: the queue seeds itself once, so the demo never opens on a blank page.
  // `seedIntakeQueue` is idempotent, so a reload does not add a second set.
  if (db.select().from(intake_events).limit(1).all().length === 0) seedIntakeQueue(db);

  const rows = db.select().from(intake_events).orderBy(desc(intake_events.received_datetime)).limit(50).all();
  const failures = classificationFailures(db);
  const unclassified = rows.filter((r) => r.state === "received").length;

  return (
    <>
      <PageHeader
        title="Intake"
        lede="What arrived, how the system read it, and what it suggests next. A person confirms every routing — nothing here creates an RFP on its own."
        actions={<NewIntakeDialog />}
      />

      {failures.size > 0 && (
        <p role="status" className="mb-4 rounded-lg border border-gov-amber/35 bg-gov-amber-tint px-4 py-3 text-sm text-gov-amber">
          <span className="font-semibold">Classification unavailable, review manually.</span> The model provider refused{" "}
          {failures.size === 1 ? "one item" : `${failures.size} items`}. Open a row and route it by hand; the review form does not need the model.
        </p>
      )}

      <Panel className="overflow-x-auto" scrollLabel="Intake events table">
        {rows.length === 0 ? (
          <EmptyState
            title="Nothing in the queue"
            body="No intake event has been recorded. Add what arrived — an email, a portal notice, a forwarded package — and the queue will classify it."
            action={<NewIntakeDialog />}
          />
        ) : (
          <table className="w-full min-w-[1000px] border-collapse">
            <caption className="sr-only">Intake events, newest first</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className={TH}>Received</th>
                <th scope="col" className={TH}>Subject</th>
                <th scope="col" className={TH}>Source</th>
                <th scope="col" className={TH}>Classification</th>
                <th scope="col" className={TH}>Confidence</th>
                <th scope="col" className={TH}>Suggested action</th>
                <th scope="col" className={TH}>State</th>
                <th scope="col" className={TH}>Review</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const failure = failures.get(row.intake_event_id);
                const rfpName = convertedRfpName(db, row.converted_rfp_id);
                return (
                  <tr key={row.intake_event_id} className="border-b border-border last:border-0 hover:bg-muted/60">
                    <td className={`${TD} whitespace-nowrap tabular-nums text-muted-foreground`}>{formatDateTime(row.received_datetime)}</td>
                    <th scope="row" className={`${TD} max-w-sm text-left font-semibold`}>
                      <Link
                        href={`/intake/${row.intake_event_id}`}
                        className="rounded-sm text-foreground underline-offset-4 outline-offset-2 hover:text-accent-strong hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span className="line-clamp-2">{row.subject_line ?? "No subject"}</span>
                      </Link>
                      <span className="mt-1 flex flex-wrap items-center gap-1.5">
                        {row.source_name === DEMO_SOURCE_NAME && (
                          <span className="inline-flex items-center rounded-sm border border-border px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                            Demo data
                          </span>
                        )}
                        <DuplicateFlag duplicateOf={row.duplicate_of_intake_event_id} />
                      </span>
                    </th>
                    <td className={`${TD} text-muted-foreground`}>
                      {label(row.source_channel)}
                      {row.sender_name && <span className="mt-0.5 block text-xs">{row.sender_name}</span>}
                    </td>
                    <td className={TD}>
                      <ClassificationChip classification={row.classification} unavailable={Boolean(failure)} />
                    </td>
                    <td className={TD}>
                      {failure ? <span className="text-sm text-muted-foreground">Not scored</span> : <ConfidenceBand value={row.recommendation_confidence} />}
                    </td>
                    <td className={TD}>{row.recommended_action ? label(row.recommended_action) : <span className="text-muted-foreground">None yet</span>}</td>
                    <td className={TD}>
                      <span className="text-sm">{label(row.state)}</span>
                      {rfpName && (
                        <Link
                          href={`/rfps/${row.converted_rfp_id}`}
                          className="mt-0.5 block max-w-[16rem] truncate text-xs text-accent-strong underline-offset-4 outline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {rfpName}
                        </Link>
                      )}
                    </td>
                    <td className={TD}>
                      <ReviewNeeded row={row} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      <p className="mt-3 max-w-2xl text-pretty text-sm text-muted-foreground">
        {unclassified > 0
          ? `${unclassified === 1 ? "One item is" : `${unclassified} items are`} waiting to be classified. Open a row to run the classifier or route it by hand.`
          : "Every item has been read. Routing is still a human decision on each one."}
      </p>
    </>
  );
}
