import { notFound, redirect } from "next/navigation";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { currentStage, lensFor, locate, nextStagePath } from "@/lib/rfp/stages";
import { compareActs } from "@/lib/today/acts";
import { me, myActs } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

/**
 * WO-UI-04, audit A5-02: lands on the stage the RFP is in (its lifecycle state). When an act in
 * that stage waits on you, that act decides where in the stage; an act left over from an earlier
 * stage stays on the "Waiting on you" line and never takes the landing. The query string carries
 * over, so `?assign=1` still opens Assign. Writer view: a writer lands on the Document instead
 * (lensFor), and their acts stay on the "Waiting on you" line.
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
  const root = `/rfps/${rfp_id}/`;
  const lens = lensFor((await me()).role, frame.facts);
  if (lens.landing) redirect(`${root}${lens.landing.replace("#", `${qs}#`)}`);
  const stage = currentStage(frame.facts);
  // The layout already read this request's acts (myActs is once per request), so the landing reuses them.
  const act = (await myActs())
    .filter((a) => a.rfpId === rfp_id && !a.running && a.group !== "waiting" && a.href.startsWith(root) && a.href.length > root.length)
    .sort(compareActs)
    .find((a) => {
      const [path, search = ""] = a.href.slice(root.length).split("#")[0].split("?");
      return locate(path.split("/"), search).stage?.key === stage;
    });
  if (act) {
    const [path, hash = ""] = act.href.split("#");
    const [stagePath, actQuery] = path.split("?");
    // The act's own query (a filter, a question) wins; anything else the link carried rides along.
    redirect(`${stagePath}${actQuery ? `?${actQuery}` : qs}${hash ? `#${hash}` : ""}`);
  }
  redirect(`${root}${nextStagePath(frame.facts)}${qs}`);
}
