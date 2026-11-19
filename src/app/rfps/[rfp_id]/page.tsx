import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { rfpLanding } from "@/lib/rfp/landing";
import { shownMe, myRfpActs } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";

/** WO-UI-04: lands on the stage the RFP is in, or on the act in it that waits on you (`rfpLanding`). */
export default async function RfpIndex({ params, searchParams }: PageProps<"/rfps/[rfp_id]">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const one of [v].flat()) if (one !== undefined) query.append(k, one);
  const qs = query.size ? `?${query}` : "";
  // The landing picks among this RFP's acts only, so it reads them (myRfpActs, once per request, shared with the layout), not every RFP's.
  redirect(await rfpLanding(rfp_id, frame.facts, (await shownMe()).role, () => myRfpActs(rfp_id), qs, await myRfpViewChoice()));
}
