import { notFound, redirect } from "next/navigation";
import { nextStagePath } from "@/components/rfp/stages";
import { chainStatus } from "@/lib/chain/status";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { myActs, myViewer } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

/**
 * WO-UI-04: lands on the stage that holds the next act. When an act waits on you in a
 * stage, that act decides (the "Waiting on you" line and the landing agree); otherwise the
 * stage facts do. The query string carries over, so `?assign=1` still opens Assign.
 */
export default async function RfpIndex({ params, searchParams }: PageProps<"/rfps/[rfp_id]">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const one of [v].flat()) if (one !== undefined) query.append(k, one);
  const qs = query.size ? `?${query}` : "";
  // The layout already read this request's acts (myActs is once per request), so the landing reuses them.
  const acts = (await myActs()).filter((a) => a.rfpId === rfp_id);
  const waiting = chainStatus(db, rfp_id, await myViewer(), new Date(), acts).waiting?.href;
  const root = `/rfps/${rfp_id}/`;
  if (waiting?.startsWith(root) && waiting.length > root.length) {
    const [path, hash = ""] = waiting.split("#");
    const [stagePath, actQuery] = path.split("?");
    // The act's own query (a filter, a question) wins; anything else the link carried rides along.
    redirect(`${stagePath}${actQuery ? `?${actQuery}` : qs}${hash ? `#${hash}` : ""}`);
  }
  redirect(`${root}${nextStagePath(frame.facts)}${qs}`);
}
