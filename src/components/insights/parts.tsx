import { ChartColumn, ChevronRight } from "lucide-react";
import Link from "@/components/ui/link";
import { Figure } from "@/components/tsi/figure";
import type { Format } from "@number-flow/react";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { PLACE_HUE } from "@/lib/design/identity";
import { CardDownload } from "./export";
import { OpenLink } from "./panel";

/**
 * The pieces every Insights view is built from: one strip of headline figures, titled
 * sections in cards, and the one empty state in place of a chart that has nothing to draw.
 */

export const Tiles = ({ children }: { children: React.ReactNode }) => (
  <section aria-label="Headline numbers" className="grid grid-cols-2 gap-x-6 gap-y-5 @3xl:gap-x-0 border-b border-border pb-6 @3xl:grid-cols-4 @3xl:divide-x @3xl:divide-border">
    {children}
  </section>
);

export function Tile({
  label,
  value,
  format,
  unit,
  sub,
  more,
  href,
}: {
  label: string;
  /** null when there is nothing to measure yet; the tile then says "None yet" (D-362). */
  value: number | null;
  format?: Format;
  unit?: string;
  sub: React.ReactNode;
  /** D-327: lines that stand apart under the sub line (what a Period counts by, the period before), each on its own line. */
  more?: (string | null | false)[];
  href?: string;
}) {
  const body = (
    <>
      {/* A tile that opens a list says so with a chevron, so it doesn't read like the rest. */}
      <span className="flex items-center gap-0.5 text-meta text-muted-foreground">
        {label}
        {href && <ChevronRight aria-hidden className="size-3 text-tertiary transition-transform group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none" />}
      </span>
      {value === null ? (
        // Rule 18: "None yet" in tertiary text at title size, never a dash glyph.
        <span className="text-title font-semibold text-tertiary">None yet</span>
      ) : (
        // Proportional digits; a lone "1" in tabular figures reads as spaced out.
        <span className="flex items-baseline gap-1 text-figure-lg font-semibold">
          <Figure value={value} format={format} />
          {unit && <span className="text-body text-muted-foreground">{unit}</span>}
        </span>
      )}
      {sub && <span className="text-meta text-pretty text-muted-foreground">{sub}</span>}
      {more?.filter(Boolean).map((m) => (
        <span key={m as string} className="text-meta text-pretty text-muted-foreground">
          {m}
        </span>
      ))}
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

/**
 * A titled Insights section, drawn as the shared card (D-206): the note opens the body, a legend sits in the band.
 * `empty`: nothing to chart yet. The chart is not drawn; the body holds the one empty state (rule 14),
 * so the card never keeps a blank chart's height or a note about a chart that isn't there. `table`:
 * the body is a table that runs to the card's edges (Table inset="card"), under the note.
 */
export function ChartCard({
  title,
  note,
  legend,
  empty,
  table = false,
  download,
  children,
  className,
}: {
  title: string;
  note?: string;
  legend?: React.ReactNode;
  empty?: string | false;
  table?: boolean;
  /** D-327: the card's rows as an Excel sheet, by its key in lib/insights/export.ts. */
  download?: { view: string; card: string };
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <Card
      id={`chart-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
      title={title}
      meta={empty ? undefined : legend}
      // A card with nothing yet keeps its band plain: there is nothing to download.
      actions={download && !empty && <CardDownload view={download.view} card={download.card} title={title} />}
      // On a phone a long title wraps in its own column and Download stays at the end of the band; a legend needs the wrap.
      oneRow={!!download && !empty && !legend}
      className={className}
      bodyClassName={empty ? "px-4" : table ? "flex min-w-0 flex-col" : "flex min-w-0 flex-col gap-4 p-4"}
    >
      {empty ? (
        <EmptyState icon={ChartColumn} hue={PLACE_HUE.insights} title={/[.!?]$/.test(empty) ? empty : `${empty}.`} />
      ) : (
        <>
          {note && <p className={cn("text-meta text-muted-foreground", table && "px-4 py-3")}>{note}</p>}
          {children}
        </>
      )}
    </Card>
  );
}

export const Key = ({ color, children }: { color: string; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden className="size-2 rounded-bar" style={{ background: color }} />
    {children}
  </span>
);

/** D-327 part c: what a view needs to make its rows open the panel: the page's query without `open`, and the open one. */
export type Opener = { base: string; open: string | null };

/** The row's `opens` and `selected`, or nothing when the row has nothing to list. */
export const opener = (o: Opener | undefined, key: string, any: boolean) =>
  o && any ? { opens: { key, href: `/insights?${o.base}&open=${encodeURIComponent(key)}` }, selected: o.open === key } : {};

export type BarSegment = { value: number; className?: string; color?: string };

/**
 * The one bar row every Insights list uses. Label, an 8 px bar, then the printed value. The row is a
 * subgrid of its BarList, so every row's bar track is the same width and a bar's length is its number
 * (a row sized on its own would give a long value a shorter track). Segments sit 2 px apart and only
 * the last one ends round. With `href` the whole row is the link; with `opens`, the whole row opens the panel
 * of what it counts (D-327 part c) and ends in a quiet chevron; without either, it is a plain row with no hover.
 * Below a small card the label takes its own line and the bar runs the card's width under it.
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
  opens,
  selected,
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
  /** D-327 part c: the panel this row opens, as its `open` key and the page's link to it. */
  opens?: { key: string; href: string };
  /** Its panel is open: the row keeps the selected surface and a left rule. */
  selected?: boolean;
}) {
  const shown = segments.filter((s) => s.value > 0);
  const total = shown.reduce((n, s) => n + s.value, 0);
  const row = (
    <>
      <span className={cn("min-w-0 truncate text-table @max-sm/bars:col-span-2", quiet && "text-muted-foreground")}>{label}</span>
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
      <span className="flex min-w-8 items-center justify-end gap-1 text-right text-meta text-muted-foreground tabular-nums">
        {value}
        {opens && <ChevronRight aria-hidden className="size-3 shrink-0 text-tertiary transition-transform group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none" />}
      </span>
    </>
  );
  const cls = "col-span-3 grid grid-cols-subgrid items-center gap-y-1 rounded-xs px-2 py-1.5 @max-sm/bars:col-span-2";
  // A row with `ariaLabel` already says its whole sentence, and a title that is only the label adds nothing:
  // either way the tooltip stays for a pointer but no hidden copy is read a second time.
  return (
    <Tip plain={!ariaLabel && title !== label} text={title}><li className="col-span-3 grid grid-cols-subgrid @max-sm/bars:col-span-2">
      {opens ? (
        <OpenLink
          href={opens.href}
          openKey={opens.key}
          aria-label={ariaLabel}
          aria-current={selected || undefined}
          className={cn(cls, "group outline-none hover:bg-surface-hover focus-visible:focus-ring pointer-coarse:min-h-11", selected && "bg-surface-selected shadow-[inset_2px_0_0_var(--activity)] hover:bg-surface-selected")}
        >
          {row}
        </OpenLink>
      ) : href ? (
        <Link href={href} aria-label={ariaLabel} className={cn(cls, "outline-none hover:bg-surface-hover focus-visible:focus-ring")}>
          {row}
        </Link>
      ) : (
        <div className={cls} role={ariaLabel ? "img" : undefined} aria-label={ariaLabel}>
          {row}
        </div>
      )}
    </li></Tip>
  );
}

/**
 * The grid the rows of one bar list share: label, bar track, value. The value column is as wide as the
 * widest value, so every track is the same width. `twoUp` sets the rows in two columns from @4xl, each
 * with its own three tracks.
 */
export const BarList = ({ label, labelWidth = "9rem", twoUp = false, children }: { label: string; labelWidth?: string; twoUp?: boolean; children: React.ReactNode }) => (
  // Its own container: below a small card (a phone), each row's label sits over a full-width bar.
  <div className="@container/bars">
  <ul
    aria-label={label}
    style={{ "--bar-label": labelWidth } as React.CSSProperties}
    className={cn(
      "-mx-2 grid grid-cols-[minmax(0,var(--bar-label))_minmax(0,1fr)_auto] gap-x-3 @max-sm/bars:grid-cols-[minmax(0,1fr)_auto]",
      twoUp && "@4xl:grid-cols-[minmax(0,var(--bar-label))_minmax(0,1fr)_auto_1.5rem_minmax(0,var(--bar-label))_minmax(0,1fr)_auto] @4xl:[&>li:nth-child(even)]:col-start-5",
    )}
  >
    {children}
  </ul>
  </div>
);
