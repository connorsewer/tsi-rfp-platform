import Link from "next/link";
import { Figure } from "@/components/tsi/figure";
import type { Format } from "@number-flow/react";
import { cn } from "@/lib/utils";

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
      <span className="text-meta text-muted-foreground">{label}</span>
      {value === null ? (
        <span className="text-figure-lg font-medium text-tertiary">
          <span aria-hidden>–</span>
          <span className="sr-only">None yet</span>
        </span>
      ) : (
        // IN-10: proportional digits; a lone "1" in tabular figures reads as spaced out.
        <span className="flex items-baseline gap-1 text-figure-lg font-semibold">
          <Figure value={value} format={format} />
          {unit && <span className="text-body font-medium text-muted-foreground">{unit}</span>}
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
