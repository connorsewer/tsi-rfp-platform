import { ActivityView } from "@/components/activity/activity-view";
import { activityView } from "@/lib/activity/activity-view";
import { getDb } from "@/lib/domain/db";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Activity · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/activity.md (WO-UI-27). Activity, at /timeline until the Wave 2 route move.
 * Keeps `?actor_type=`, `?family=`, `?correlation_id=` and `?ai=` from the old page.
 */
export default async function ActivityPage({ params }: PageProps<"/rfps/[rfp_id]/timeline">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const { rows, runs, spend, work } = activityView(getDb(), rfp_id);
  return <ActivityView rfpId={rfp_id} rows={rows} runs={runs} spend={spend} work={work} />;
}
