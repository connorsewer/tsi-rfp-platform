import { notFound } from "next/navigation";
import { Properties } from "@/components/rfp/overview/brief";
import { onRecord } from "@/components/rfp/on-record";
import { Measures } from "@/components/rfp/overview/measures";
import { Lead, leadSub, RecentActivity, yourMove } from "@/components/rfp/overview/next-done";
import { Noticed } from "@/components/rfp/overview/noticed";
import { OpenWorkCard } from "@/components/rfp/overview/open-work";
import { lineNames, lineSub, listsOpenWork, rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { RunChartView, RunSentence, runHeld } from "@/components/rfp/overview/run-chart";
import { PageFrame } from "@/components/tsi/page-header";
import { latestPackage } from "@/lib/decide/context";
import { getDb } from "@/lib/domain/db";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { rfpOverview } from "@/lib/rfp/overview";
import { labelInSentence } from "@/lib/rfp/state-words";
import { myRfpActs, myViewer } from "@/lib/shell/me";
import { isMyMove } from "@/lib/today/acts";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { cn } from "@/lib/utils";

export const metadata = { title: "Overview · Signet" };
export const dynamic = "force-dynamic";

/** Each section settles in a beat after the one above it; nothing moves under reduced motion. */
const SETTLE = "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-[3px] motion-safe:fill-mode-both duration-(--dur-2) ease-out-ui";
const settle = (i: number) => ({ className: SETTLE, style: { animationDelay: `${i * 30}ms` } });

/**
 * docs/ui/pages/overview.md (D-193), canonical screen one (unified plan PR 4, DESIGN.md rules 3 and 4). The RFP for
 * someone walking in cold, led by what needs them: their move at the `lead` role with its one primary act (else the
 * RFP's next open act, quiet; closed, the outcome, signed). Then where it stands, the run and what the system noticed,
 * each in a card; the lead alone has none (D-299). The side column holds "On the record", where the recorded decision is a signed row and the
 * system's read is one line, then the recent activity. A read of stored records: no model call, and every link goes to
 * the page that owns the thing. The person's queue is Today's, so the lead counts the rest of theirs and links there.
 *
 * D-206: two columns from @4xl, the 330 px side column at the end. Below @4xl they stack: the lead, the main column,
 * then the side column. The sections settle in a beat apart; nothing moves under reduced motion.
 */
export default async function OverviewPage({ params }: PageProps<"/rfps/[rfp_id]/overview">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const acts = await myRfpActs(rfp_id);
  const ov = rfpOverview(db, rfp_id, { frame, yours: acts });
  if (!ov) notFound();
  // D-481 step 3: from drafting to the send, the lead is open work's next line and the list is its lines,
  // the same words the header's chip, the RFP list and Today read.
  const viewer = await myViewer();
  const open = !ov.closed && listsOpenWork(frame.rfp.lifecycle_state) ? rfpOpenWork(db, rfp_id, { viewer: new Set(typeof viewer === "string" ? [] : viewer.ids) }) : null;
  const line = open?.next ?? null;
  const lineYours = !!line && typeof line.person === "string" && typeof viewer !== "string" && viewer.ids.includes(line.person);
  const move = ov.closed || open ? null : yourMove(ov.next);
  // The rest of the person's queue on this RFP is Today's: the lead counts it and links there.
  const more = move ? acts.filter((a) => a.rfpId === rfp_id && isMyMove(a) && a.id !== move.id).length : 0;
  // With no move of theirs, the RFP's next open act leads, quiet, as a link; waiting on others, that line does.
  const next = !move && !ov.closed ? (ov.next.items[0] ?? null) : null;
  // The system's word, only while nobody has decided; once someone has, the decision's row says it.
  const suggested = ov.verdict.system?.pending ? labelInSentence(latestPackage(db, rfp_id)?.recommended_decision) : null;
  // While the chart is held its sentence closes "Where it stands", not a section of its own.
  const hasMeasures = ov.measures.some((m) => m.key !== "spend" && (ov.closed || m.key !== "days"));
  const runFooter = !!ov.run && runHeld(ov.run) && hasMeasures;
  // Closed, a held run says only how it ended, which the lead already says.
  const runSaid = !!ov.run && !(ov.closed && ov.run.sentence === ov.run.lead);
  const progress = ov.run && ov.run.total > 0 ? { done: ov.run.done.at(-1)?.[1] ?? 0, drafted: ov.run.drafted.at(-1)?.[1] ?? 0, total: ov.run.total } : null;
  let i = 0;
  return (
    <PageFrame width="full" className="@container/ov gap-card-gap @4xl:grid @4xl:grid-cols-[minmax(0,1fr)_theme(--spacing-side-column)] @4xl:items-start">
      <div className="@container flex min-w-0 flex-col gap-card-gap">
        <div {...settle(i++)} className={cn(SETTLE, "empty:hidden")}>
          {open ? (
            line ? (
              <Lead yours={lineYours} label={lineYours ? "Your next step" : "Next up"} title={line.words} sub={lineSub(line)} act={line.place ? { label: line.place.words, href: line.place.href, primary: lineYours } : undefined} />
            ) : open.lines.length === 0 ? (
              <Lead yours={false} label="Next up" title="Nothing is open before the send." act={{ label: "Go to Export", href: `/rfps/${rfp_id}/export`, primary: false }} />
            ) : (
              <Lead yours={false} label="Next up" title={open.lines[0].words} sub={open.lines[0].when} />
            )
          ) : move ? (
            <Lead yours label="Your next step" title={move.title} sub={leadSub(move)} act={{ label: `Open ${move.where}`, href: move.href, primary: true }} more={more} />
          ) : ov.closed ? (
            <Lead yours={false} label="Outcome" title={ov.verdict.word} sub={ov.verdict.by} />
          ) : next ? (
            <Lead yours={false} label="Next on this RFP" title={next.title} sub={leadSub(next)} act={{ label: `Open ${next.where}`, href: next.href, primary: false }} />
          ) : ov.next.waiting ? (
            <Lead yours={false} label="Waiting on others" title={ov.next.waiting} />
          ) : null}
        </div>
        {hasMeasures && (
          <div {...settle(i++)}>
            <Measures measures={ov.measures} closed={ov.closed} progress={progress} footer={runFooter && runSaid && ov.run ? <RunSentence run={ov.run} /> : undefined} />
          </div>
        )}
        {ov.run && !runFooter && runSaid && (
          <div {...settle(i++)}>
            <RunChartView run={ov.run} closed={ov.closed} planHref={`/rfps/${rfp_id}/plan`} />
          </div>
        )}
        {open && open.lines.length > 0 && (
          <div {...settle(i++)}>
            <OpenWorkCard lines={open.lines} names={lineNames(db)} lead={line?.key ?? null} />
          </div>
        )}
        {ov.noticed.length > 0 && (
          <div {...settle(i++)}>
            <Noticed rfpId={ov.rfp_id} findings={ov.noticed} />
          </div>
        )}
      </div>
      <div className="@container flex min-w-0 flex-col gap-card-gap">
        <div {...settle(i++)}>
          <Properties record={onRecord(frame, ov.decidedAt)} brief={ov.brief} name={ov.name} analysis={ov.analysis} suggested={suggested || null} gatesTile={ov.measures.some((m) => m.key === "gates")} spend={ov.spend} rfpId={rfp_id} />
        </div>
        <RecentActivity done={ov.done} rfpId={rfp_id} />
      </div>
    </PageFrame>
  );
}
