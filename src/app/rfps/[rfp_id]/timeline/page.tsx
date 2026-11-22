import { ActivityView } from "@/components/activity/activity-view";
import { activityView } from "@/lib/activity/activity-view";
import { getDb } from "@/lib/domain/db";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { setNextStepAction } from "@/app/work/actions";

export const metadata = { title: "Activity · Signet" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/activity.md (WO-UI-27). Activity, at /timeline until the Wave 2 route move.
 * Keeps `?actor_type=`, `?family=`, `?correlation_id=` and `?ai=` from the old page.
 */
export default async function ActivityPage({ params }: PageProps<"/rfps/[rfp_id]/timeline">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const { rows, cleared, runs, spend, work } = activityView(db, rfp_id);
  const putBack = cleared && (await seesRfpEdits(db, rfp_id)) ? setNextStepAction.bind(null, rfp_id) : null;
  return <ActivityView rfpId={rfp_id} rows={rows} runs={runs} spend={spend} work={work} cleared={cleared} putBack={putBack} />;
}
