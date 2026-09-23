"use client";

import { Bar, BarChart, CartesianGrid, LabelList, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis, type RectangleProps, type TooltipContentProps } from "recharts";
import type { QuarterResult, StageCount } from "@/lib/insights/leadership";
import { money } from "./format";

/**
 * Insights charts. dataviz rules: one series in the brand blue, a second only as the gray
 * that recedes (lost), thin marks with rounded data ends, a recessive grid, text in text
 * tokens, and a hover band across the whole slot (interactive-hit-areas) so no bar has to
 * be aimed at. Every value is also printed, so the tooltip only adds detail.
 */

const SERIES = "var(--chart-3)";
const RECEDE = "var(--chart-5)";
const TICK = { fill: "var(--muted-foreground)", fontSize: 12 };

function Tip({ active, payload, label }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-overlay">
      <p className="font-medium text-foreground">{label}</p>
      {payload.map((p) => (
        <p key={String(p.dataKey)} className="flex items-center gap-1.5 text-muted-foreground tabular-nums">
          <span aria-hidden className="size-2 rounded-[2px]" style={{ background: p.color }} />
          {p.name}: {p.value}
        </p>
      ))}
    </div>
  );
}

function StageTip({ active, payload }: TooltipContentProps) {
  if (!active || !payload?.length) return null;
  const s = payload[0].payload as StageCount;
  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-overlay">
      <p className="font-medium text-foreground">{s.label}</p>
      <p className="text-muted-foreground tabular-nums">
        {s.count} {s.count === 1 ? "RFP" : "RFPs"}
        {s.valued > 0 ? ` · ${money(s.value_usd)} estimated${s.valued < s.count ? ` (${s.valued} of ${s.count} valued)` : ""}` : " · no value recorded"}
      </p>
    </div>
  );
}

const stageValue = (s: StageCount) => (s.count === 0 ? "0" : s.valued > 0 ? `${s.count} · ${money(s.value_usd)}` : String(s.count));

/** Open RFPs by stage, in process order. */
export function StageChart({ stages }: { stages: StageCount[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <div role="img" aria-label={`Open RFPs by stage: ${stages.map((s) => `${s.label} ${s.count}`).join(", ")}`}>
      <ResponsiveContainer width="100%" height={stages.length * 36 + 8}>
        <BarChart data={stages} layout="vertical" margin={{ top: 4, right: 96, bottom: 4, left: 0 }} barCategoryGap={10}>
          <XAxis type="number" hide domain={[0, max]} allowDecimals={false} />
          <YAxis type="category" dataKey="label" width={176} tickLine={false} axisLine={false} tick={{ ...TICK, fill: "var(--foreground)", fontSize: 13 }} />
          <Tooltip content={StageTip} cursor={{ fill: "var(--surface-hover)" }} isAnimationActive={false} />
          <Bar dataKey="count" fill={SERIES} radius={[0, 4, 4, 0]} maxBarSize={16} minPointSize={2} isAnimationActive={false}>
            <LabelList dataKey="count" position="right" offset={8} content={(p) => <StageLabel {...p} stages={stages} />} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function StageLabel(p: { x?: number | string; y?: number | string; width?: number | string; height?: number | string; index?: number; stages: StageCount[] }) {
  const s = p.stages[p.index ?? 0];
  if (!s) return null;
  const x = Number(p.x ?? 0) + Number(p.width ?? 0) + 8;
  const y = Number(p.y ?? 0) + Number(p.height ?? 0) / 2;
  return (
    <text x={x} y={y} dominantBaseline="central" fontSize={12} fill="var(--muted-foreground)" className="tabular-nums">
      {stageValue(s)}
    </text>
  );
}

/** Won and lost per quarter, the win rate under each quarter's label. */
export function QuarterChart({ quarters }: { quarters: QuarterResult[] }) {
  const data = quarters.map((q) => ({ ...q, rate: q.won + q.lost ? `${Math.round((q.won / (q.won + q.lost)) * 100)}% won` : "No outcomes" }));
  const max = Math.max(1, ...data.map((d) => d.won + d.lost));
  return (
    <div role="img" aria-label={`Won and lost by quarter: ${data.map((d) => `${d.label} ${d.won} won, ${d.lost} lost`).join("; ")}`}>
      <ResponsiveContainer width="100%" height={210}>
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--border-strong)" }} height={44} tick={<QuarterTick data={data} />} interval={0} />
          <YAxis hide allowDecimals={false} domain={[0, max]} />
          <Tooltip content={Tip} cursor={{ fill: "var(--surface-hover)" }} isAnimationActive={false} />
          {/* The top segment of each column carries the rounded end, so a quarter with no losses still ends round. */}
          <Bar dataKey="won" name="Won" stackId="o" fill={SERIES} maxBarSize={44} isAnimationActive={false} shape={(p: RectangleProps & { payload?: QuarterResult }) => <Rectangle {...p} radius={p.payload?.lost ? 0 : [4, 4, 0, 0]} />} />
          <Bar dataKey="lost" name="Lost" stackId="o" fill={RECEDE} maxBarSize={44} radius={[4, 4, 0, 0]} isAnimationActive={false} />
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
