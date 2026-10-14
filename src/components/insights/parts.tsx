import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Figure } from "@/components/tsi/figure";
import type { Format } from "@number-flow/react";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";

/**
 * The pieces every Insights view is built from: one strip of headline figures, titled
 * sections without boxes, and one-line empty states that never keep a chart's height.
 */

export const Tiles = ({ children }: { children: React.ReactNode }) => (
  <section aria-label="Headline numbers" className="grid grid-cols-2 gap-x-6 gap-y-5 @3xl:gap-x-0 border-y border-border py-5 @3xl:grid-cols-4 @3xl:divide-x @3xl:divide-border">
    {children}
  </section>
);

export function Tile({
  label,
  value,
  format,
  unit,
  sub,
  href,
}: {
  label: string;
  /** null when there is nothing to measure yet; the sub line says why. */
  value: number | null;
  format?: Format;
  unit?: string;
  sub: React.ReactNode;
  href?: string;
}) {
  const body = (
    <>
      {/* IN-09: a tile that opens a list says so with a chevron, so it doesn't read like the rest. */}
      <span className="flex items-center gap-0.5 text-meta text-muted-foreground">
        {label}
        {href && <ChevronRight aria-hidden className="size-3 text-tertiary transition-transform group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none" />}
      </span>
      {value === null ? (
        // Rule 18 (change 17): "None yet" in tertiary text at title size, never a dash glyph.
        <span className="text-title font-semibold text-tertiary">None yet</span>
      ) : (
        // IN-10: proportional digits; a lone "1" in tabular figures reads as spaced out.
        <span className="flex items-baseline gap-1 text-figure-lg font-semibold">
          <Figure value={value} format={format} />
          {unit && <span className="text-body text-muted-foreground">{unit}</span>}
        </span>
      )}
      <span className="text-meta text-pretty text-muted-foreground">{sub}</span>
    </>
  );
  const cls = "flex min-w-0 flex-col gap-1 @3xl:px-5 @3xl:first:pl-0";
  return href ? (
    <Link href={href} className={cn(cls, "group rounded-xs outline-none focus-visible:focus-ring [&>span:first-child]:group-hover:text-foreground")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** A titled block: 16/22 title, one line on what it counts, an optional legend, then the chart or table. */
export function Card({ title, note, legend, children, className }: { title: string; note: string; legend?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-4", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="text-title-sm font-semibold text-balance">{title}</h2>
          <p className="text-meta text-muted-foreground">{note}</p>
        </div>
        {legend}
      </div>
      {children}
    </section>
  );
}

export const Quiet = ({ children }: { children: React.ReactNode }) => <p className="text-table text-pretty text-muted-foreground">{children}</p>;

export const Key = ({ color, children }: { color: string; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden className="size-2 rounded-bar" style={{ background: color }} />
    {children}
  </span>
);

export type BarSegment = { value: number; className?: string; color?: string };

/**
 * Audit 2 IN-05: the one bar row every Insights list uses. Label, an 8 px bar, then the printed
 * value, on one grid, so rows line up across cards. Segments sit 2 px apart and only the last one
 * ends round. With `href` the whole row is the link (IN-01); without, it is a plain row with no hover.
 */
export function BarRow({
  label,
  value,
  segments,
  max,
  href,
  ariaLabel,
  title,
  quiet,
  marker,
  labelWidth = "11rem",
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  segments: BarSegment[];
  /** What a full-width bar stands for. */
  max: number;
  href?: string;
  /** The row said as a sentence, for a link or for `role="img"` on a plain row. */
  ariaLabel?: string;
  title?: string;
  /** Empty or unexplained: the label recedes. */
  quiet?: boolean;
  /** A reference line across the bar, as a share of `max` (0 to 1). */
  marker?: number;
  labelWidth?: string;
}) {
  const shown = segments.filter((s) => s.value > 0);
  const total = shown.reduce((n, s) => n + s.value, 0);
  const row = (
    <>
      <span className={cn("min-w-0 truncate text-table", quiet && "text-muted-foreground")}>{label}</span>
      <span aria-hidden className="relative flex h-2 min-w-0 items-center">
        {total > 0 && (
          <span className="flex h-full gap-[2px]" style={{ width: `${Math.max(1.5, (total / Math.max(1, max)) * 100)}%` }}>
            {shown.map((s, i) => (
              <span
                key={i}
                className={cn("h-full min-w-[2px]", i === shown.length - 1 && "rounded-r-bar", s.className ?? (s.color ? undefined : "bg-data-1"))}
                style={{ flexGrow: s.value, background: s.color }}
              />
            ))}
          </span>
        )}
        {marker !== undefined && <span className="absolute -inset-y-1 w-px bg-foreground/60" style={{ left: `${Math.min(100, marker * 100)}%` }} />}
      </span>
      <span className="min-w-8 text-right text-meta text-muted-foreground tabular-nums">{value}</span>
    </>
  );
  const cls = "grid grid-cols-[minmax(0,var(--bar-label))_minmax(0,1fr)_auto] items-center gap-3 rounded-xs px-2 py-1.5";
  const style = { "--bar-label": labelWidth } as React.CSSProperties;
  return (
    <Tip plain text={title}><li>
      {href ? (
        <Link href={href} aria-label={ariaLabel} style={style} className={cn(cls, "outline-none hover:bg-surface-hover focus-visible:focus-ring")}>
          {row}
        </Link>
      ) : (
        <div style={style} className={cls} role={ariaLabel ? "img" : undefined} aria-label={ariaLabel}>
          {row}
        </div>
      )}
    </li></Tip>
  );
}

/** The list around BarRows. */
export const BarList = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <ul aria-label={label} className="-mx-2 flex flex-col">
    {children}
  </ul>
);
