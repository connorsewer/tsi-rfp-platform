import { notFound } from "next/navigation";
import { Analysis } from "@/components/rfp/overview/analysis";
import { Brief, Decision } from "@/components/rfp/overview/brief";
import { Measures } from "@/components/rfp/overview/measures";
import { NextUp, RecentActivity, YourMove, yourMove } from "@/components/rfp/overview/next-done";
import { Noticed } from "@/components/rfp/overview/noticed";
import { RunChartView } from "@/components/rfp/overview/run-chart";
import { PageFrame } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { entityForLine } from "@/lib/rfp/entity";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { label } from "@/lib/rfp/labels";
import { rfpOverview } from "@/lib/rfp/overview";
import { myActs } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { cn } from "@/lib/utils";

export const metadata = { title: "Overview · TSI RFX" };
export const dynamic = "force-dynamic";

/** Each section settles in a beat after the one above it; nothing moves under reduced motion. */
const SETTLE = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-[3px] motion-safe:fill-mode-both duration-(--dur-2) ease-out-ui";
const settle = (i: number) => ({ className: SETTLE, style: { animationDelay: `${i * 30}ms` } });

/**
 * docs/ui/pages/overview.md (D-193). The RFP for someone walking in cold: what it is and where TSI
 * stands, the numbers people quote, how far along it is, what the system's analysis says (labeled
 * as the system's), what it noticed, and what's next. A read of stored records: no model call, and
 * every link goes to the page that owns the thing.
 *
 * D-206: two columns from @4xl. The main column holds the decision, the brief, where it stands, the
 * run, the analysis and what the system noticed; the 330 px side column holds the person's move (with
 * its button, DESIGN.md rule 3), what's next and the recent activity. Below @4xl they stack, side first.
 */
export default async function OverviewPage({ params }: PageProps<"/rfps/[rfp_id]/overview">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const ov = rfpOverview(db, rfp_id, { frame, yours: await myActs() });
  if (!ov) notFound();
  const move = ov.closed ? null : yourMove(ov.next);
  // The header's identity tag names a sister company (D-206); the brief doesn't say it again.
  const entity = frame.rfp.entity ?? entityForLine(frame.rfp.line_of_business);
  let i = 0;
  return (
    <PageFrame width="full" className="@container/ov mx-auto max-w-content-max gap-card-gap @4xl:grid @4xl:grid-cols-[minmax(0,1fr)_theme(--spacing-side-column)] @4xl:items-start">
      <div className="@container flex min-w-0 flex-col gap-card-gap">
        {/* Stacked, the person's move leads the page; side by side it heads the side column instead. */}
        {move && (
          <div {...settle(i++)} className={cn(SETTLE, "@4xl/ov:hidden")}>
            <YourMove move={move} id="ov-move-stacked" />
          </div>
        )}
        <div {...settle(i++)}>
          <Decision verdict={ov.verdict} closed={ov.closed} />
        </div>
        <div {...settle(i++)}>
          <Brief brief={ov.brief} entity={entity === "TSI" ? null : label(entity)} />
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
      </div>
      <div className="@container flex min-w-0 flex-col gap-card-gap empty:hidden">
        {move && (
          <div {...settle(i++)} className={cn(SETTLE, "hidden @4xl/ov:block")}>
            <YourMove move={move} />
          </div>
        )}
        <NextUp next={ov.next} rfpId={rfp_id} skip={move?.id} />
        <RecentActivity done={ov.done} rfpId={rfp_id} />
      </div>
    </PageFrame>
  );
}
