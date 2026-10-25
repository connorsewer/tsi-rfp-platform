"use client";

import { Clock } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import type { RunChart } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";

/** The plot's height in px; the line-end labels are placed and kept apart in these px. */
const PLOT = 120;
/** The plot's top and bottom padding inside its 0 to 100 box, so a line at zero or at the total isn't clipped. */
const PAD = 4;
/** Two line-end labels closer than this in px are pushed apart. */
const LABEL_GAP = 16;

/** Each count's line as steps: a count holds until the day it changes. */
const steps = (line: Array<[number, number]>) => line.flatMap(([d, n], i) => (i ? [[d, line[i - 1][1]] as const, [d, n] as const] : [[d, n] as const]));

/** Places labels at their y, pushed apart so none sits closer than `gap` to the next, and kept inside 0 to `max`. */
export function spread(ys: number[], gap: number, max: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) order[k].y = Math.max(order[k].y, order[k - 1].y + gap);
  const over = order.length ? order.at(-1)!.y - max : 0;
  if (over > 0) for (const o of order) o.y -= over;
  for (let k = order.length - 2; k >= 0; k--) order[k].y = Math.min(order[k].y, order[k + 1].y - gap);
  const out = new Array<number>(ys.length);
  for (const o of order) out[o.i] = o.y;
  return out;
}

/**
 * The run's drawing: lines in a 0 to 100 box stretched to the plot (strokes keep their weight), the words
 * and marks in HTML over it so they never stretch. The lines wipe in once over `dur-4`; under reduced motion
 * they are drawn at rest. The plan's milestones are press targets on the axis (44 px, Left and Right move
 * between them); the line under the plot names the pressed one, or the next one ahead.
 */
export function RunPlot({ run, planHref }: { run: RunChart; planHref: string }) {
  // A little room after Today when it is the last day drawn, so its mark doesn't sit on the edge.
  const span = run.days + (run.today !== null && run.today >= run.days ? Math.max(1, run.days * 0.04) : 0);
  const x = (d: number) => (d / span) * 100;
  const y = (n: number) => (run.total > 0 ? PAD + (1 - n / run.total) * (100 - 2 * PAD) : 100 - PAD);
  const last = run.today ?? run.ended ?? run.days;
  const path = (line: Array<[number, number]>) => steps(line).map(([d, n], i) => `${i ? "L" : "M"}${x(d)},${y(n)}`).join("");
  const endD = run.drafted.at(-1)?.[1] ?? null;
  const endA = run.approved.at(-1)?.[1] ?? null;
  const ends = [
    endD !== null && { key: "drafted", n: endD, word: "drafted", dot: "bg-data-2" },
    endA !== null && { key: "approved", n: endA, word: "approved", dot: "bg-data-1" },
  ].filter((e): e is { key: string; n: number; word: string; dot: string } => !!e);
  // The plan's date heads the labels at the total, where its line ends; the counts stack under it.
  const placed = spread(
    [...(run.pace ? [(y(run.total) / 100) * PLOT - 8] : []), ...ends.map((e) => (y(e.n) / 100) * PLOT - 8)],
    LABEL_GAP,
    PLOT - 14,
  );
  const paceAt = run.pace ? placed[0] : null;
  const endAt = run.pace ? placed.slice(1) : placed;

  const next = run.ticks.findIndex((t) => t.ahead);
  const [picked, setPicked] = useState<number | null>(null);
  const marks = useRef<Array<HTMLButtonElement | null>>([]);
  const strip = useRef<HTMLDivElement>(null);
  const shown = picked ?? (next >= 0 ? next : null);
  const focusAt = run.ticks.length ? (shown ?? 0) : -1;
  const pick = (i: number) => {
    setPicked(i);
    marks.current[i]?.focus();
  };
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? run.ticks.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    pick(Math.max(0, Math.min(run.ticks.length - 1, to)));
  };
  // Marks a day apart overlap their 44 px targets: a press takes the mark nearest the pointer.
  const onPress = (e: React.MouseEvent, i: number) => {
    const box = strip.current?.getBoundingClientRect();
    if (!e.detail || !box) return pick(i);
    const at = ((e.clientX - box.left) / box.width) * 100;
    pick(run.ticks.reduce((best, t, k) => (Math.abs(x(t.at) - at) < Math.abs(x(run.ticks[best].at) - at) ? k : best), 0));
  };
  const anchor = (at: number) => (x(at) > 80 ? "-translate-x-full" : x(at) < 12 ? "" : "-translate-x-1/2");
  const due = run.due;
  // Sent and due both named on the axis: each reads away from the other, so they never overlap.
  const sentBefore = due && run.submitted ? run.submitted.at <= due.at : null;
  const shownTick = shown !== null ? run.ticks[shown] : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="relative pr-24">
        <div className="relative" style={{ height: PLOT, marginTop: 18 }}>
          {/* What the chart is out of: a hairline at the total. */}
          <span aria-hidden className="absolute left-0 -translate-y-full pb-0.5 text-label-xs text-tertiary tabular-nums" style={{ top: `${y(run.total)}%` }}>
            {run.total} answers
          </span>

          <svg aria-hidden className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
            {run.today !== null && <rect x={x(run.today)} y={y(run.total)} width={Math.max(0, 100 - x(run.today))} height={y(0) - y(run.total)} className="fill-surface-hover" />}
            <line x1="0" x2="100" y1={y(run.total)} y2={y(run.total)} className="stroke-border-strong" strokeWidth="1" strokeDasharray="1 3" vectorEffect="non-scaling-stroke" />
            <line x1="0" x2="100" y1={y(0)} y2={y(0)} className="stroke-border-strong" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            {run.pace && <line x1={x(run.pace.from)} x2={x(run.pace.to)} y1={y(0)} y2={y(run.total)} className="stroke-tertiary" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
            {due && <line x1={x(due.at)} x2={x(due.at)} y1={y(run.total)} y2={y(0)} className="stroke-foreground" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
            {run.today !== null && <line x1={x(run.today)} x2={x(run.today)} y1="-4" y2={y(0)} className="stroke-activity" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          </svg>

          {/* The two lines, wiped in once from the left. */}
          <div aria-hidden className="absolute inset-0 motion-safe:animate-draw">
            <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
              {run.approved.length > 1 && <path d={`${path(run.approved)}L${x(last)},${y(0)}L${x(run.approved[0][0])},${y(0)}Z`} className="fill-data-1" fillOpacity={0.07} />}
              {run.drafted.length > 1 && <path d={path(run.drafted)} fill="none" className="stroke-data-2" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
              {run.approved.length > 1 && <path d={path(run.approved)} fill="none" className="stroke-data-1" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
            </svg>
            {ends.map((e) => (
              <span key={e.key} className={cn("absolute size-2 -translate-1/2 rounded-full", e.dot)} style={{ left: `${x(last)}%`, top: `${y(e.n)}%` }} />
            ))}
          </div>

          {run.pace && (
            <>
              <span aria-hidden className="absolute size-1.5 -translate-1/2 rounded-full border border-tertiary bg-card" style={{ left: `${x(run.pace.to)}%`, top: `${y(run.total)}%` }} />
            </>
          )}
          {run.today !== null && (
            <span aria-hidden className="absolute -translate-x-1/2 -translate-y-full pb-1 text-label-xs font-semibold text-activity" style={{ left: `${x(run.today)}%`, top: "-4%" }}>
              Today
            </span>
          )}
        </div>

        {/* Each line named with its count at its end; at phone width the plan's date joins them. */}
        <ul aria-hidden className="absolute top-0 right-0 w-24 text-meta text-muted-foreground" style={{ marginTop: 18, height: PLOT }}>
          {ends.map((e, i) => (
            <li key={e.key} className="absolute left-2 whitespace-nowrap tabular-nums" style={{ top: endAt[i] }}>
              <span className="font-semibold text-foreground">{e.n}</span> {e.word}
            </li>
          ))}
          {run.pace && paceAt !== null && (
            <li className="absolute left-2 text-meta whitespace-nowrap text-tertiary" style={{ top: paceAt }}>
              Plan by {run.pace.when}
            </li>
          )}
        </ul>

        {/* The axis: the plan's milestones as marks, then the start, the due date and the close in words. */}
        <div ref={strip} className="relative mr-0" style={{ height: 40 }}>
          {run.ticks.length > 0 && (
            <div role="group" aria-label="The plan’s milestones">
              {run.ticks.map((t, i) => (
                <button
                  key={`${t.label}-${t.at}`}
                  ref={(el) => {
                    marks.current[i] = el;
                  }}
                  type="button"
                  tabIndex={i === focusAt ? 0 : -1}
                  aria-label={`${t.label}, ${t.when}`}
                  aria-pressed={picked === i}
                  onClick={(e) => onPress(e, i)}
                  onKeyDown={(e) => onKey(e, i)}
                  className="group/mark absolute top-0 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-sm outline-none focus-visible:focus-ring"
                  style={{ left: `${x(t.at)}%`, marginTop: 9 }}
                >
                  <span
                    className={cn(
                      "size-2 rotate-45 border border-tertiary bg-card transition-colors duration-(--dur-1)",
                      shown === i ? "border-foreground bg-foreground" : "group-hover/mark:border-foreground",
                    )}
                  />
                </button>
              ))}
            </div>
          )}
          <span aria-hidden className={cn("absolute bottom-0 left-0 text-label-xs text-tertiary tabular-nums", due && x(due.at) < 30 && "invisible")}>
            {run.startWhen}
          </span>
          {due && (
            <span
              className={cn(
                "absolute bottom-0 inline-flex items-center gap-1 rounded-xs px-1.5 py-px text-label-xs font-semibold whitespace-nowrap",
                due.late > 0 ? "bg-foreground text-background" : "border border-foreground text-foreground",
                sentBefore === null ? anchor(due.at) : sentBefore ? "" : "-translate-x-full",
              )}
              style={{ left: `${x(due.at)}%` }}
            >
              <Clock aria-hidden className="size-3" />
              {due.late > 0 ? `Late ${due.late === 1 ? "1 day" : `${due.late} days`}` : `Due ${due.when}`}
            </span>
          )}
          {run.submitted && (
            <span aria-hidden className={cn("absolute bottom-0 text-label-xs font-semibold whitespace-nowrap text-foreground", sentBefore === null ? anchor(run.submitted.at) : sentBefore ? "-translate-x-full pr-1.5" : "pl-1.5")} style={{ left: `${x(run.submitted.at)}%` }}>
              Submitted {run.submitted.when}
            </span>
          )}
        </div>
      </div>

      {(shownTick || run.ticks.length > 0) && (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-divider pt-2.5 text-meta text-muted-foreground">
          <span aria-live="polite" className="min-w-0">
            {shownTick ? (
              <>
                {picked === null ? "Next: " : ""}
                <span className="font-semibold text-foreground">{shownTick.label}</span>, {shownTick.when}
              </>
            ) : (
              "Press a mark to see the milestone."
            )}
          </span>
          <Link href={planHref} className="underline decoration-border-strong underline-offset-2 outline-none hover:text-foreground focus-visible:focus-ring">
            Open the plan
          </Link>
        </p>
      )}
    </div>
  );
}
