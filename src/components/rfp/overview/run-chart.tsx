import type { RunChart } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { Card } from "@/components/tsi/card";

/** The plot's top and bottom padding inside its 0 to 100 box, so a line at zero or at the total isn't clipped. */
const PAD = 6;
/** A tick label needs about this share of the width; a closer one drops its label (the mark stays). */
const LABEL_ROOM = 9;

/**
 * D-193 section 3, the run: the one time chart in the app. Stages as a band (done, here, and
 * what is ahead dashed), the plan's milestones as ticks, answers drafted and approved as two lines,
 * the plan's pace dashed, today in `activity`. Neutral marks only: no verdict hue, and the lines draw in once (D-206).
 * The drawing is hidden from assistive tech and the sentence under it says what it shows.
 * At 400 px the drafted line and the tick labels drop before anything scrolls sideways.
 */
/** True while the chart has nothing to draw: the sentence alone says where it stands (Change 9). */
export const runHeld = (run: RunChart) => !(run.total > 0 && (run.drafted.length > 1 || run.approved.length > 1));

/** The one sentence under the chart, also its accessible text. */
export function RunSentence({ run }: { run: RunChart }) {
  return (
    <p className="text-body text-pretty">
      <span className="font-semibold">{run.lead}</span>
      {run.sentence.length > run.lead.length && <> {run.sentence.slice(run.lead.length).trim()}</>}
    </p>
  );
}

export function RunChartView({ run, closed }: { run: RunChart; closed: boolean }) {
  const x = (d: number) => (d / run.days) * 100;
  const y = (n: number) => (run.total > 0 ? 100 - PAD - (n / run.total) * (100 - 2 * PAD) : 100 - PAD);
  const points = (line: Array<[number, number]>) => line.map(([d, n]) => `${x(d)},${y(n)}`).join(" ");
  const labelled: Array<{ at: number; label: string }> = [];
  for (const t of [...run.ticks].sort((a, b) => a.at - b.at)) if (!labelled.length || x(t.at) - x(labelled.at(-1)!.at) >= LABEL_ROOM) labelled.push(t);
  // Held until a line has two points: a lone pace diagonal and a Today mark at the edge say less than the sentence.
  const lines = run.total > 0 && (run.drafted.length > 1 || run.approved.length > 1);
  const sentence = <RunSentence run={run} />;

  // Change 9: a chart needs two points. Before a drafted or approved line has them, only the sentence says where it stands.
  const title = closed ? "How it ran" : "How far along";
  if (!lines)
    return (
      <Card id="ov-run" title={title} bodyClassName="px-4 py-3">
        {sentence}
      </Card>
    );

  return (
    <Card
      id="ov-run"
      title={title}
      bodyClassName="flex flex-col gap-3 p-4 @xl:p-5"
      meta={
          <ul aria-hidden className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground">
            <li className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3.5 rounded-bar bg-fill-strong" />
              Approved
            </li>
            <li className="inline-flex items-center gap-1.5 @max-xl:hidden">
              <span className="h-0.5 w-3.5 rounded-bar bg-data-2" />
              Drafted
            </li>
            {run.pace && (
              <li className="inline-flex items-center gap-1.5">
                <span className="w-3.5 border-t-2 border-dashed border-tertiary" />
                The plan’s pace
              </li>
            )}
          </ul>
      }
    >
      <div aria-hidden className="flex flex-col gap-1.5">
        {/* The stages, as one band. */}
        <div className="relative h-6">
          {run.bands.map((b) => (
            <span
              key={`${b.label}-${b.from}`}
              className={cn(
                "absolute inset-y-0 flex items-center overflow-hidden rounded-xs px-1.5 text-label-xs whitespace-nowrap",
                b.state === "done" && "bg-surface-hover text-muted-foreground",
                b.state === "here" && "bg-surface-selected font-semibold text-foreground",
                b.state === "planned" && "border border-dashed border-border-strong text-tertiary",
              )}
              style={{ left: `${x(b.from)}%`, width: `max(${x(b.to) - x(b.from)}%, 4px)` }}
            >
              <span className="truncate">{b.label}</span>
            </span>
          ))}
        </div>

        {/* The plot: lines are drawn in a 0 to 100 box stretched to the width; strokes keep their weight. */}
        <div className={cn("relative", lines ? "h-28" : "h-8")}>
          <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
            <line x1="0" x2="100" y1={100 - PAD} y2={100 - PAD} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            {run.ticks.map((t) => (
              <line key={`${t.label}-${t.at}`} x1={x(t.at)} x2={x(t.at)} y1="0" y2="100" className="stroke-border-strong" strokeWidth="1" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
            ))}
            {lines && run.pace && <line x1={x(run.pace.from)} x2={x(run.pace.to)} y1={y(0)} y2={y(run.total)} className="stroke-tertiary" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
            {lines && run.drafted.length > 1 && (
              <polyline points={points(run.drafted)} fill="none" className="stroke-data-2 motion-safe:animate-draw @max-xl:hidden" pathLength={1} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            )}
            {lines && run.approved.length > 1 && <polyline points={points(run.approved)} fill="none" className="stroke-fill-strong motion-safe:animate-draw" pathLength={1} strokeWidth="2.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
            {run.today !== null && <line x1={x(run.today)} x2={x(run.today)} y1="0" y2="100" className="stroke-activity" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          </svg>
          {run.today !== null && (
            <span className="absolute -top-0.5 -translate-x-1/2 rounded-xs bg-surface px-1 text-label-xs font-semibold text-activity" style={{ left: `${x(run.today)}%` }}>
              Today
            </span>
          )}
        </div>

        {/* The plan's milestones, named; at phone width the marks stay and the names go. */}
        {labelled.length > 0 && (
          <div className="relative h-4 @max-xl:hidden">
            {labelled.map((t, i) => (
              <span
                key={`${t.label}-${t.at}`}
                className={cn("absolute top-0 max-w-40 truncate text-label-xs font-normal text-tertiary", i === labelled.length - 1 && x(t.at) > 85 ? "-translate-x-full" : x(t.at) > 4 && "-translate-x-1/2")}
                style={{ left: `${x(t.at)}%` }}
              >
                {t.label}
              </span>
            ))}
          </div>
        )}
      </div>

      {sentence}
    </Card>
  );
}
