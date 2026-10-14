import { notFound } from "next/navigation";
import { Analysis } from "@/components/rfp/overview/analysis";
import { Brief } from "@/components/rfp/overview/brief";
import { Measures } from "@/components/rfp/overview/measures";
import { NextAndDone } from "@/components/rfp/overview/next-done";
import { Noticed } from "@/components/rfp/overview/noticed";
import { RunChartView } from "@/components/rfp/overview/run-chart";
import { PageFrame } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { rfpOverview } from "@/lib/rfp/overview";
import { myActs } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Overview · TSI RFX" };
export const dynamic = "force-dynamic";

/** Each section settles in a beat after the one above it; nothing moves under reduced motion. */
const SETTLE = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-[3px] motion-safe:fill-mode-both duration-(--dur-2) ease-out-ui";
const settle = (i: number) => ({ className: SETTLE, style: { animationDelay: `${i * 30}ms` } });

/**
 * docs/ui/pages/overview.md (D-193). The RFP for someone walking in cold: what it is and where TSI
 * stands, the numbers people quote, how far along it is, what the system's analysis says (labeled
 * as the system's), what it noticed, and what's next. A read of stored records: no model call, and
 * nothing here acts; every link goes to the page that owns the thing.
 */
export default async function OverviewPage({ params }: PageProps<"/rfps/[rfp_id]/overview">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const ov = rfpOverview(db, rfp_id, { frame, yours: await myActs() });
  if (!ov) notFound();
  let i = 0;
  return (
    <PageFrame width="wide" className="gap-8">
      <div {...settle(i++)}>
        <Brief brief={ov.brief} verdict={ov.verdict} closed={ov.closed} />
      </div>
      {ov.measures.length > 0 && (
        <div {...settle(i++)}>
          <Measures measures={ov.measures} spend={ov.spend.parts} closed={ov.closed} />
        </div>
      )}
      {ov.run && (
        <div {...settle(i++)}>
          <RunChartView run={ov.run} closed={ov.closed} />
        </div>
      )}
      {ov.analysis && (
        <div {...settle(i++)}>
          <Analysis analysis={ov.analysis} rfpId={rfp_id} />
        </div>
      )}
      {ov.noticed.length > 0 && (
        <div {...settle(i++)}>
          <Noticed rfpId={ov.rfp_id} findings={ov.noticed} />
        </div>
      )}
      <div {...settle(i++)}>
        <NextAndDone next={ov.next} done={ov.done} rfpId={rfp_id} />
      </div>
    </PageFrame>
  );
}
