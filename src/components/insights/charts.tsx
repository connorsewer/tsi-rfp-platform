"use client";

import { usdCompact } from "@/lib/format/money";
import { Bar, BarChart, CartesianGrid, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis, type RectangleProps, type TooltipContentProps } from "recharts";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { usePrefersReducedMotion } from "@number-flow/react";
import type { QuarterResult, StageCount } from "@/lib/insights/leadership";
import { RECEDE, SERIES } from "./format";

/**
 * Insights charts. dataviz rules: a neutral data ramp (ink, then the gray that recedes), so
 * blue stays for focus and activity; thin marks with 2px data ends; a recessive grid; text in
 * text tokens; and a hover band across the whole slot (interactive-hit-areas) so no bar has
 * to be aimed at. Every value is also printed, so the tooltip only adds detail.
 */


function Tip({ active, payload, label }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-sm border border-border bg-popover px-2.5 py-1.5 text-meta shadow-overlay">
      <p className="font-medium text-foreground">{label}</p>
      {payload.map((p) => (
        <p key={String(p.dataKey)} className="flex items-center gap-1.5 text-muted-foreground tabular-nums">
          <span aria-hidden className="size-2 rounded-bar" style={{ background: p.color }} />
          {p.name}: {p.value}
        </p>
      ))}
    </div>
  );
}

/** Waiting bids have their own view on RFPs; every other stage filters the live list. */
const stageHref = (key: string) => (key === "awaiting" ? "/rfps?view=awaiting-outcome" : `/rfps?stage=${key}`);

const stageDetail = (s: StageCount) =>
  `${s.label}: ${s.count} ${s.count === 1 ? "RFP" : "RFPs"}${s.valued > 0 ? `, ${usdCompact(s.value_usd)} estimated${s.valued < s.count ? ` (${s.valued} of ${s.count} valued)` : ""}` : ""}`;

/**
 * Open RFPs by stage, in process order. Plain rows rather than an SVG chart: the label, a
 * thin bar on the ink ramp and the printed value line up like a table, and an empty stage
 * shows no mark at all.
 */
export function StageChart({ stages }: { stages: StageCount[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <ul aria-label="Open RFPs by stage" className="-mx-2 flex flex-col">
      {stages.map((s) => {
        const row = (
          <>
            <span className={cn("truncate text-table", s.count === 0 && "text-muted-foreground")}>{s.label}</span>
            <span aria-hidden className="h-2 min-w-0">
              {s.count > 0 && <span className="block h-full rounded-r-bar bg-data-1" style={{ width: `${(s.count / max) * 100}%` }} />}
            </span>
            <span className="min-w-12 text-right text-meta text-muted-foreground tabular-nums">
              <span className={cn(s.count > 0 && "font-medium text-foreground")}>{s.count}</span>
              {s.valued > 0 && <span> · {usdCompact(s.value_usd)}</span>}
              <span className="sr-only"> {s.count === 1 ? "RFP" : "RFPs"}</span>
            </span>
          </>
        );
        const grid = "grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] items-center gap-3 rounded-xs px-2 py-1.5";
        // Audit 2 IN-01: a stage with RFPs in it opens them; an empty one is a plain row with no hover.
        return (
          <li key={s.key}>
            {s.count > 0 ? (
              <Link href={stageHref(s.key)} aria-label={`${stageDetail(s)}. Open them`} className={cn(grid, "outline-none hover:bg-surface-hover focus-visible:focus-ring")}>
                {row}
              </Link>
            ) : (
              <div className={grid}>{row}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Won and lost per quarter, the win rate under each quarter's label. */
export function QuarterChart({ quarters }: { quarters: QuarterResult[] }) {
  const still = usePrefersReducedMotion();
  const data = quarters.map((q) => ({ ...q, rate: q.won + q.lost ? `${Math.round((q.won / (q.won + q.lost)) * 100)}% won` : "No outcomes" }));
  const max = Math.max(1, ...data.map((d) => d.won + d.lost));
  return (
    <div role="img" aria-label={`Won and lost by quarter: ${data.map((d) => `${d.label} ${d.won} won, ${d.lost} lost`).join("; ")}`}>
      <ResponsiveContainer width="100%" height={210}>
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="var(--data-grid)" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border-strong)" }} height={44} tick={<QuarterTick data={data} />} interval={0} />
          <YAxis hide allowDecimals={false} domain={[0, max]} />
          <Tooltip content={Tip} cursor={{ fill: "var(--surface-hover)" }} isAnimationActive={false} />
          {/* The top segment of each column carries the rounded end, so a quarter with no losses still ends round. */}
          <Bar dataKey="won" name="Won" stackId="o" fill={SERIES} maxBarSize={40} isAnimationActive={!still} animationDuration={600} shape={(p: RectangleProps & { payload?: QuarterResult }) => <Rectangle {...p} radius={p.payload?.lost ? 0 : [2, 2, 0, 0]} />} />
          <Bar dataKey="lost" name="Lost" stackId="o" fill={RECEDE} maxBarSize={40} radius={[2, 2, 0, 0]} isAnimationActive={!still} animationDuration={600} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function QuarterTick(p: { x?: number | string; y?: number | string; payload?: { value: string; index: number }; data: Array<{ label: string; rate: string }> }) {
  const d = p.data.find((q) => q.label === p.payload?.value);
  return (
    <g transform={`translate(${Number(p.x ?? 0)},${Number(p.y ?? 0)})`}>
      <text y={12} textAnchor="middle" fontSize={12} fill="var(--foreground)">
        {p.payload?.value}
      </text>
      <text y={28} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)" className="tabular-nums">
        {d?.rate}
      </text>
    </g>
  );
}
