import Link from "@/components/ui/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";
import { cn } from "@/lib/utils";

/**
 * DESIGN.md "Workbench". The one list-and-detail layout: Today, an intake item, Library › To review
 * (and, later, Draft and Review). The page title (`PageHeader`) opens the list column and names the
 * view; the list column holds its filter and `QueueRow`s; the detail opens with a `WorkbenchHead`
 * (the item's title at `title-sm`, one facts line) and then flat `WorkbenchSection`s, or a card only
 * where the same content is a card on its own page.
 *
 * `narrow` says what a pane narrower than 48rem shows: "list" (the queue; Today before an act is
 * picked), "detail" (the item; the list is a wide-pane aid), or "stack" (the list above the item, the
 * pane scrolling as one page).
 */
export type Narrow = "list" | "detail" | "stack";

export function Workbench({
  list,
  listLabel,
  listClassName,
  detailLabel,
  narrow = "detail",
  wide = false,
  children,
  after,
}: {
  list: React.ReactNode;
  listLabel: string;
  listClassName?: string;
  detailLabel?: string;
  narrow?: Narrow;
  /** A list whose rows carry two meta lines (Today) takes 420 px from 64rem. */
  wide?: boolean;
  /** The detail pane's contents: a `WorkbenchPane`, or a scroller and a pinned footer. */
  children: React.ReactNode;
  /** Beside the two columns, drawing nothing (key handlers). */
  after?: React.ReactNode;
}) {
  return (
    // The container is the outer element: a container query only reaches what is inside it.
    <div data-bleed className="@container/bench h-full min-h-0">
      <div className={cn("flex h-full min-h-0", narrow === "stack" && "@max-3xl/bench:h-auto @max-3xl/bench:min-h-full @max-3xl/bench:flex-col")}>
      <aside
        aria-label={listLabel}
        className={cn(
          "@container min-w-0 shrink-0 flex-col border-divider [--row-x:var(--gutter)] @3xl/bench:flex @3xl/bench:w-[360px] @3xl/bench:border-r",
          narrow === "detail" ? "hidden" : "flex w-full",
          narrow === "stack" && "@max-3xl/bench:border-b @3xl/bench:min-h-0",
          wide && "@5xl/bench:w-[420px]",
          listClassName,
        )}
      >
        {list}
      </aside>
      <section aria-label={detailLabel} className={cn("@container min-w-0 flex-1 flex-col @3xl/bench:flex", narrow === "list" ? "hidden" : "flex", narrow === "stack" && "@max-3xl/bench:flex-none")}>
        {children}
      </section>
      {after}
      </div>
    </div>
  );
}

/** The detail's scroller with the gutter and measure every workbench shares. */
export function WorkbenchPane({ stack = false, children }: { stack?: boolean; children: React.ReactNode }) {
  return <div className={cn("min-h-0 flex-1 overflow-y-auto px-(--gutter) pt-5 pb-8", stack && "@max-3xl/bench:flex-none @max-3xl/bench:overflow-visible")}>{children}</div>;
}

/** A section's title inside a workbench: a label at 600, the same over every rule. */
export const SECTION_LABEL = "text-table font-semibold";

/** The item's title at `title-sm` (rule 15), one facts line under it, and at most one quiet act at the end. */
export function WorkbenchHead({ title, meta, aside, id, ref, className }: { title: React.ReactNode; meta?: React.ReactNode; aside?: React.ReactNode; id?: string; /** A host that moves focus to the title after a step. */ ref?: React.Ref<HTMLHeadingElement>; className?: string }) {
  return (
    <div className={cn("flex items-start gap-3", className)}>
      <div className="min-w-0 flex-1">
        <h2 id={id} ref={ref} tabIndex={ref ? -1 : undefined} className="text-title-sm font-semibold text-pretty outline-none">
          {title}
        </h2>
        {meta && <div className="mt-0.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-table text-muted-foreground">{meta}</div>}
      </div>
      {aside && <div className="shrink-0">{aside}</div>}
    </div>
  );
}

type StepTo = { href: string } | { onClick: () => void };

/** A touch press area of 44 px around a 28 px button, drawn by nothing. */
const TOUCH = "relative pointer-coarse:size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-2";

/**
 * Deciding one item: the line above the item's title that says which queue it is in and where, with the
 * step to the item before and after ("Intake · 1 of 4 ‹ ›"). The title under it is the item's own, so
 * the pane never reads as a decision on all of them. Arrows link on a page and press in place on Today.
 * They never wrap: the first item has no Previous and the last no Next. On a touch screen each arrow's
 * press area grows to 44 px with padding around the drawn button.
 */
export function WorkbenchStep({ label, at, count, tail, prev, next, className }: { label: React.ReactNode; at: number; count: number; /** After the place: what the queue holds beyond the items the arrows reach ("76 to review"). */ tail?: string; prev?: StepTo | null; next?: StepTo | null; className?: string }) {
  const arrow = (to: StepTo | null | undefined, name: string, Icon: typeof ChevronLeft, shown: boolean) =>
    to && shown ? (
      "href" in to ? (
        <Button variant="outline" size="icon-sm" aria-label={name} className={TOUCH} render={<Link href={to.href} scroll={false} />} nativeButton={false}>
          <Icon aria-hidden />
        </Button>
      ) : (
        <Button type="button" variant="outline" size="icon-sm" aria-label={name} className={TOUCH} onClick={to.onClick}>
          <Icon aria-hidden />
        </Button>
      )
    ) : null;
  return (
    <div className={cn("flex min-h-7 items-center gap-2 text-table text-muted-foreground", className)}>
      <span className="min-w-0 truncate tabular-nums">
        {label}
        {count > 1 && ` · ${(at + 1).toLocaleString("en-US")} of ${count.toLocaleString("en-US")}`}
        {tail && ` · ${tail}`}
      </span>
      <span className="ml-auto flex shrink-0 gap-1 pointer-coarse:gap-4">
        {arrow(prev, "Previous item", ChevronLeft, at > 0)}
        {arrow(next, "Next item", ChevronRight, at < count - 1)}
      </span>
    </div>
  );
}

/** A flat detail section: a hairline above, one label, then its content. The first section of a pane has no rule when `first`. */
export function WorkbenchSection({ title, aside, id, first = false, className, children }: { title?: React.ReactNode; aside?: React.ReactNode; id?: string; first?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={title && id ? id : undefined} className={cn("flex flex-col gap-2", !first && "border-t border-border pt-4", className)}>
      {title && (
        <div className="flex items-baseline justify-between gap-3">
          <h3 id={id} className={SECTION_LABEL}>
            {title}
          </h3>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

const ROW = "grid items-start gap-3 border-b border-divider px-(--row-x,1rem) py-2.5 outline-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2";

/**
 * One queue row for every workbench list: the title at 500 (600 only for an unread row, with its dot),
 * meta in secondary text, an optional leading tile, and a trailing date or chip. The caller wraps it in
 * an `li`.
 */
export function QueueRow({
  href,
  selected,
  tile,
  title,
  titleClassName = "truncate",
  titleAttr,
  meta,
  trailing,
  unread = false,
  muted = false,
  replace = false,
  tabIndex,
  className,
}: {
  href: string;
  selected: boolean;
  tile?: React.ReactNode;
  title: React.ReactNode;
  /** How a long title ends: `truncate` (default), `line-clamp-2`, or empty to wrap. */
  titleClassName?: string;
  titleAttr?: string;
  meta?: React.ReactNode;
  trailing?: React.ReactNode;
  unread?: boolean;
  muted?: boolean;
  replace?: boolean;
  tabIndex?: number;
  className?: string;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      replace={replace}
      aria-current={selected ? "true" : undefined}
      tabIndex={tabIndex}
      className={cn(ROW, tile ? "grid-cols-[26px_minmax(0,1fr)_auto]" : "grid-cols-[minmax(0,1fr)_auto]", selected && "row-selected hover:bg-surface-selected", className)}
    >
      {tile}
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-table">
          {unread && <span aria-label="Needs a person" className="size-1.5 shrink-0 rounded-full bg-activity" />}
          <Tip plain text={titleAttr}>
            <span className={cn("min-w-0", unread ? "font-semibold" : "font-medium", muted ? "text-muted-foreground" : "text-foreground", titleClassName)}>{title}</span>
          </Tip>
        </span>
        {meta && <span className="mt-px block text-meta leading-4 text-muted-foreground">{meta}</span>}
      </span>
      {trailing && <span className="flex flex-col items-end gap-1 text-meta whitespace-nowrap text-muted-foreground">{trailing}</span>}
    </Link>
  );
}
