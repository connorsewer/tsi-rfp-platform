import { notFound } from "next/navigation";
import { Decision } from "@/components/rfp/overview/brief";
import { Measures } from "@/components/rfp/overview/measures";
import { RecentActivity, YourMove, yourMove } from "@/components/rfp/overview/next-done";
import { Noticed } from "@/components/rfp/overview/noticed";
import { RunChartView, RunSentence, runHeld } from "@/components/rfp/overview/run-chart";
import { PageFrame } from "@/components/tsi/page-header";
import { latestPackage } from "@/lib/decide/context";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { rfpOverview } from "@/lib/rfp/overview";
import { labelInSentence } from "@/lib/rfp/state-words";
import { myActs } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { cn } from "@/lib/utils";

export const metadata = { title: "Overview · Signet" };
export const dynamic = "force-dynamic";

/** Each section settles in a beat after the one above it; nothing moves under reduced motion. */
const SETTLE = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-[3px] motion-safe:fill-mode-both duration-(--dur-2) ease-out-ui";
const settle = (i: number) => ({ className: SETTLE, style: { animationDelay: `${i * 30}ms` } });

/**
 * docs/ui/pages/overview.md (D-193). The RFP for someone walking in cold: what it is and where TSI
 * stands, the numbers people quote, how far along it is, one line of the system's analysis with the
 * way to Decision, and what it noticed. A read of stored records: no model call, and every link goes
 * to the page that owns the thing. The person's queue is Today's, so this page names only their move
 * and how many more of theirs wait there.
 *
 * D-206: two columns from @4xl. The main column holds the decision, where it stands, the
 * run and what the system noticed; the 330 px side column holds the person's move (with
 * its button, DESIGN.md rule 3) and the recent activity. Below @4xl they stack, side first.
 */
export default async function OverviewPage({ params }: PageProps<"/rfps/[rfp_id]/overview">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const acts = await myActs();
  const ov = rfpOverview(db, rfp_id, { frame, yours: acts });
  if (!ov) notFound();
  const move = ov.closed ? null : yourMove(ov.next);
  // The rest of the person's queue on this RFP is Today's: Your move counts it and links there.
  const more = move ? acts.filter((a) => a.rfpId === rfp_id && a.group !== "waiting" && a.id !== move.id).length : 0;
  // The system's word, only while nobody has decided; once someone has, the header's "over the suggestion" says it.
  const suggested = ov.verdict.system?.pending ? labelInSentence(latestPackage(db, rfp_id)?.recommended_decision) : null;
  // While the chart is held its sentence is a footer under "Where it stands", not a card of its own.
  const hasMeasures = ov.measures.some((m) => ov.closed || m.key !== "days");
  const runFooter = !!ov.run && runHeld(ov.run) && hasMeasures;
  let i = 0;
  return (
    <PageFrame width="full" className="@container/ov mx-auto gap-card-gap @4xl:grid @4xl:grid-cols-[minmax(0,1fr)_theme(--spacing-side-column)] @4xl:items-start">
      <div className="@container flex min-w-0 flex-col gap-card-gap">
        {/* Stacked, the person's move leads the page; side by side it heads the side column instead. */}
        {move && (
          <div {...settle(i++)} className={cn(SETTLE, "@4xl/ov:hidden")}>
            <YourMove move={move} more={more} id="ov-move-stacked" />
          </div>
        )}
        <div {...settle(i++)}>
          <Decision verdict={ov.verdict} closed={ov.closed} name={ov.name} brief={ov.brief} analysis={ov.analysis} suggested={suggested || null} gatesTile={ov.measures.some((m) => m.key === "gates")} rfpId={rfp_id} />
        </div>
        {ov.measures.length > 0 && (
          <div {...settle(i++)}>
            <Measures measures={ov.measures} spend={ov.spend.parts} closed={ov.closed} footer={runFooter && ov.run ? <RunSentence run={ov.run} /> : undefined} />
          </div>
        )}
        {ov.run && !runFooter && (
          <div {...settle(i++)}>
            <RunChartView run={ov.run} closed={ov.closed} planHref={`/rfps/${rfp_id}/plan`} />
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
            <YourMove move={move} more={more} />
          </div>
        )}
        <RecentActivity done={ov.done} rfpId={rfp_id} />
      </div>
    </PageFrame>
  );
}
