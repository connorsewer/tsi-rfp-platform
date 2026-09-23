import { LeadershipView } from "@/components/insights/leadership-view";
import { PageHeader } from "@/components/rfp/page-header";
import { getDb } from "@/lib/domain/db";
import { leadershipInsights } from "@/lib/insights/leadership";

export const metadata = { title: "Insights · TSI RFX" };
export const dynamic = "force-dynamic";

/** Insights › Leadership: where the RFPs stand, what's due, how bids turn out. Read-only. */
export default function InsightsPage() {
  const data = leadershipInsights(getDb());
  return (
    <>
      <PageHeader title="Insights" lede="Where the open RFPs stand, what's due next and how bids turn out, from the records the app keeps." />
      <LeadershipView data={data} />
    </>
  );
}
